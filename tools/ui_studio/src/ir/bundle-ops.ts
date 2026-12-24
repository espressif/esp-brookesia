import { tr as localize } from '../i18n/index.ts';
import {
  getConstantReferencePath,
  getManifestAssetLoadability,
  getStudioAssetAtLocation,
  getStudioBindingOptionCount,
  getStudioConstants,
  hasUnresolvedBindingAssets,
  listAssetLoadScopes,
  listCoLoadableManifestAssets,
  listManifestAssets,
  listManifestScopes,
  listManifestValidationScopes,
  normalizeAssetPath,
  listResolvedStudioAssets,
  listScopedTemplateDefinitions,
  replaceResolvedStudioAsset,
  resolveManifestAssetIds,
  resolveStudioAsset,
  resolveStudioConstant,
  resolveStudioConstants,
  resolveStudioString,
  resolveStudioValue,
  rewriteManifestFileRegistrations,
  type AssetLocation,
  type CanvasResolution,
  type ResolvedStudioAsset,
} from '../agent/studio-asset-resolution.ts';
import type {
  JsonUiAnimation,
  JsonUiEventBinding,
  JsonUiEventType,
  JsonUiImageEntry,
  JsonUiImageSetAsset,
  JsonUiLayout,
  JsonUiNode,
  JsonUiPackageBundle,
  JsonUiScalar,
  JsonUiScreenAsset,
  JsonUiScreenFlow,
  JsonUiScreenFlowTransition,
  JsonUiStyle,
  JsonUiTemplateAsset,
  StudioSidecarMeta,
  StudioVisualDocument,
  WasmResolvedFrame,
} from './types.ts';
import { getBuiltInPlaceholderPng, inspectPngHeader } from './widget-catalog.ts';

export interface StudioTreeItem {
  path: string;
  parentPath: string;
  id: string;
  type: string;
  depth: number;
  node: JsonUiNode;
  children: StudioTreeItem[];
}

export interface ValidationDiagnostic {
  severity: 'error' | 'warning';
  category?: 'structure' | 'reference' | 'compatibility';
  file: string;
  path: string;
  message: string;
  screenId?: string;
  nodePath?: string;
  fixKind?:
    | 'replace-missing-constant'
    | 'switch-to-zh-font'
    | 'fix-binding-field'
    | 'split-aot-binding-key';
  fixToken?: string;
}

/**
 * Binding subject value types enforced by esp-brookesia's AOT codegen (`tools/jsonui_codegen/rules/rules.json` E030/E031).
 * A single `storeKey` cannot mix `'string'` and `'int'` subjects during C generation.
 */
export const AOT_BINDING_SUBJECT_TYPES: Record<string, 'string' | 'int'> = {
  'labelProps.text': 'string',
  'textInputProps.text': 'string',
  'textInputProps.placeholder': 'string',
  'rangeProps.value': 'int',
  'toggleProps.checked': 'int',
  'dropdownProps.selectedIndex': 'int',
  'commonProps.hidden': 'int',
  'commonProps.disabled': 'int',
};

export function getAotBindingSubjectType(fieldPath: string): 'string' | 'int' | null {
  return AOT_BINDING_SUBJECT_TYPES[fieldPath] ?? null;
}

const STYLE_COLOR_BINDING_PROPERTIES = [
  'bgColor',
  'bgGradientColor',
  'textColor',
  'borderColor',
  'lineColor',
  'arcColor',
  'arcGradientColor',
  'shadowColor',
  'imageRecolor',
];
const STYLE_COLOR_BINDING_FIELDS = new Set(
  STYLE_COLOR_BINDING_PROPERTIES.map((field) => `style.${field}`),
);

// Match the SDK's runtime_binding.cpp conversions, including style fields addressed
// through stateStyles and partStyles. Simulated writes also accept 1/0 for booleans.
const BOOLEAN_SIM_BINDING_FIELDS = new Set([
  'commonProps.hidden',
  'commonProps.disabled',
  'commonProps.clickable',
  'commonProps.scrollable',
  'commonProps.pressLock',
  'commonProps.checkable',
  'commonProps.checked',
  'toggleProps.checked',
  'checkboxProps.checked',
  'frameViewProps.autoRegisterOutput',
  'textInputProps.password',
  'textInputProps.multiline',
  'keyboardProps.popovers',
  'style.arcRounded',
]);

const INT32_SIM_BINDING_FIELDS = new Set([
  'commonProps.angle',
  'commonProps.zoom',
  'imageProps.recolorOpacity',
  'imageProps.angle',
  'imageProps.offsetX',
  'imageProps.offsetY',
  'imageProps.zoom',
  'textInputProps.maxLength',
  'rangeProps.value',
  'rangeProps.min',
  'rangeProps.max',
  'rangeProps.step',
  'tableProps.rows',
  'tableProps.columns',
  'style.bgMainStop',
  'style.bgGradientStop',
  'style.bgGradientOpacity',
  'style.opacity',
  'style.imageOpacity',
  'style.imageRecolorOpacity',
  'style.arcOpacity',
  'style.arcGradientSegments',
  'placement.gridColumn',
  'placement.gridRow',
  'placement.gridColumnSpan',
  'placement.gridRowSpan',
  'placement.flexGrow',
]);

type SimDimensionKind = 'dp' | 'sp' | 'pivot' | 'offset' | 'size' | 'iconSize' | 'ratio' | 'tracks';

const DIMENSION_SIM_BINDING_FIELDS = new Map<string, SimDimensionKind>([
  ['commonProps.pivotX', 'pivot'],
  ['commonProps.pivotY', 'pivot'],
  ['imageProps.pivotX', 'pivot'],
  ['imageProps.pivotY', 'pivot'],
  ['keyboardProps.iconSize', 'iconSize'],
  ['style.borderWidth', 'dp'],
  ['style.radius', 'dp'],
  ['style.padding', 'dp'],
  ['style.paddingLeft', 'dp'],
  ['style.paddingRight', 'dp'],
  ['style.paddingTop', 'dp'],
  ['style.paddingBottom', 'dp'],
  ['style.margin', 'dp'],
  ['style.marginLeft', 'dp'],
  ['style.marginRight', 'dp'],
  ['style.marginTop', 'dp'],
  ['style.marginBottom', 'dp'],
  ['style.shadowWidth', 'dp'],
  ['style.shadowOffsetX', 'dp'],
  ['style.shadowOffsetY', 'dp'],
  ['style.lineWidth', 'dp'],
  ['style.arcWidth', 'dp'],
  ['style.fontSize', 'sp'],
  ['style.imageFontSize', 'sp'],
  ['layout.gap', 'dp'],
  ['layout.gridTemplateColumns', 'tracks'],
  ['layout.gridTemplateRows', 'tracks'],
  ['placement.width', 'size'],
  ['placement.height', 'size'],
  ['placement.x', 'offset'],
  ['placement.y', 'offset'],
  ['placement.aspectRatio', 'ratio'],
]);

const SIM_ALIGNMENT_VALUES = [
  'start',
  'center',
  'end',
  'space_between',
  'space_around',
  'space_evenly',
  'stretch',
  'max',
];
const FLEXIBLE_SIM_ENUMS = new Map<string, readonly string[]>([
  ['frameViewProps.colorFormat', ['r_g_b565', 'r_g_b888']],
  ['layout.type', ['none', 'flex', 'grid', 'max']],
  ['layout.flexFlow', ['row', 'column', 'row_wrap', 'column_wrap', 'max']],
  ['layout.mainAlign', SIM_ALIGNMENT_VALUES],
  ['layout.crossAlign', SIM_ALIGNMENT_VALUES],
  ['placement.mode', ['flow', 'absolute', 'relative', 'max']],
  ['placement.alignSelf', SIM_ALIGNMENT_VALUES],
  [
    'placement.align',
    [
      'top_left',
      'top_mid',
      'top_right',
      'bottom_left',
      'bottom_mid',
      'bottom_right',
      'left_mid',
      'right_mid',
      'center',
      'out_top_left',
      'out_top_mid',
      'out_top_right',
      'out_bottom_left',
      'out_bottom_mid',
      'out_bottom_right',
      'out_left_top',
      'out_left_mid',
      'out_left_bottom',
      'out_right_top',
      'out_right_mid',
      'out_right_bottom',
      'max',
    ],
  ],
]);

// Match the C++ flexible enum parser's PascalCase/camelCase to snake_case conversion.
function normalizeSdkEnum(value: string): string {
  return value.replace(/[A-Z]/g, (letter, index) => `${index ? '_' : ''}${letter.toLowerCase()}`);
}

function baseSimBindingField(fieldPath: string): string {
  return fieldPath.startsWith('stateStyles.') || fieldPath.startsWith('partStyles.')
    ? `style.${fieldPath.slice(fieldPath.lastIndexOf('.') + 1)}`
    : fieldPath;
}

function isIndexSimBindingField(fieldPath: string): boolean {
  return fieldPath.endsWith('.selectedIndex') || fieldPath.endsWith('.activeTab');
}

export function isIntegerSimBindingField(fieldPath: string): boolean {
  return (
    INT32_SIM_BINDING_FIELDS.has(baseSimBindingField(fieldPath)) ||
    isIndexSimBindingField(fieldPath)
  );
}

export function isBooleanSimBindingField(fieldPath: string): boolean {
  return BOOLEAN_SIM_BINDING_FIELDS.has(baseSimBindingField(fieldPath));
}

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

function isSimInt32(value: string): boolean {
  const num = Number(value);
  return /^[+-]?\d+$/.test(value) && num >= INT32_MIN && num <= INT32_MAX;
}

export function normalizeSimBindingValue(fieldPath: string, value: string): string {
  if (isBooleanSimBindingField(fieldPath)) {
    const lower = value.trim().toLowerCase();
    if (lower === 'true' || lower === '1') return 'true';
    if (lower === 'false' || lower === '0') return 'false';
  } else if (isIntegerSimBindingField(fieldPath)) {
    const trimmed = value.trim();
    if (isSimInt32(trimmed)) return String(Number(trimmed));
  } else if (DIMENSION_SIM_BINDING_FIELDS.has(baseSimBindingField(fieldPath))) {
    const trimmed = value.trim();
    return isSimInt32(trimmed) ? String(Number(trimmed)) : trimmed;
  }
  return value;
}

function readSimFloat(value: string): number {
  const token = value.trimStart();
  if (token !== token.trimEnd()) return NaN;
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) {
    return Math.fround(Number(token));
  }
  // The SDK's strtof also accepts hexadecimal floating-point values.
  const hex = /^([+-]?)0x([\da-f]*)(?:\.([\da-f]*))?(?:p([+-]?\d+))?$/i.exec(token);
  if (!hex) return NaN;
  const [, sign, whole, fraction = '', exponent = '0'] = hex;
  const mantissa = Number.parseInt(whole + fraction, 16);
  return Math.fround(
    (sign === '-' ? -mantissa : mantissa) * 2 ** (Number(exponent) - 4 * fraction.length),
  );
}

function isSimLength(value: string, unit: string, scale: number, min = INT32_MIN): boolean {
  if (!value.endsWith(unit)) return isSimInt32(value) && Number(value) >= min;
  const scaled = Math.fround(readSimFloat(value.slice(0, -unit.length)) * scale);
  const rounded = Math.sign(scaled) * Math.round(Math.abs(scaled));
  return rounded >= min && rounded <= INT32_MAX;
}

function isSimDimension(value: string, density: number): boolean {
  return (
    value === 'match' ||
    value === 'wrap' ||
    (value.endsWith('%') ? isSimLength(value, '%', 1, 0) : isSimLength(value, 'dp', density))
  );
}

function getSimDimensionError(
  kind: SimDimensionKind,
  value: string,
  density: number,
): string | undefined {
  switch (kind) {
    case 'dp':
    case 'sp':
      if (!isSimLength(value, kind, density)) return `an integer or a numeric ${kind} value`;
      return;
    case 'pivot':
      if (!isSimLength(value, '%', 1)) return 'an integer or a numeric percentage';
      return;
    case 'offset':
      if (
        !(value.endsWith('%') ? isSimLength(value, '%', 1, 0) : isSimLength(value, 'dp', density))
      ) {
        return 'an integer, a numeric dp value, or a non-negative percentage';
      }
      return;
    case 'size':
      if (!isSimDimension(value, density)) {
        return "an integer, a numeric dp value, a non-negative percentage, 'match', or 'wrap'";
      }
      return;
    case 'iconSize':
      if (!isSimLength(value, 'dp', density, 0)) {
        return 'a non-negative fixed dimension (integer or dp)';
      }
      return;
    case 'ratio': {
      const parts = value.split(':').map(readSimFloat);
      if (parts.length <= 2 && parts.every((part) => Number.isFinite(part) && part > 0)) return;
      return "a positive number or a positive ratio (e.g. '16:9')";
    }
    case 'tracks': {
      let tracks: unknown;
      try {
        tracks = JSON.parse(value);
      } catch {
        return 'a JSON array of dimensions';
      }
      if (
        !Array.isArray(tracks) ||
        // JSON.parse merges integer and floating-point tokens into number. The SDK
        // accepts only integer tokens or dimension strings in grid tracks.
        /[.eE]/.test(value.replace(/"(?:[^"\\]|\\.)*"/g, '')) ||
        !tracks.every((track) =>
          typeof track === 'string'
            ? isSimDimension(track, density)
            : typeof track === 'number' && isSimInt32(String(track)),
        )
      ) {
        return 'a JSON array of dimensions';
      }
    }
  }
}

function parseSimDropdownOptions(value: string): string[] | undefined {
  try {
    const options: unknown = JSON.parse(value);
    if (Array.isArray(options) && options.every((option) => typeof option === 'string')) {
      return options;
    }
  } catch {
    // The SDK expects a JSON string array in the binding store.
  }
}

function mayHaveSimImageId(
  bundle: JsonUiPackageBundle,
  resolution: CanvasResolution,
  id: string,
): boolean {
  // The SDK accepts an empty binding value to clear the image.
  if (id === '') return true;
  const constants = getStudioConstants(bundle, resolution);
  // Defer to the SDK if an expression cannot be resolved statically at this canvas size.
  const isUnresolved = (value: unknown) => typeof value === 'string' && value.startsWith('${');
  return listManifestAssets(bundle, resolution).some(({ asset }) => {
    if (!isPropertyMap(asset) || asset.type !== 'imageSet') return false;
    const images = resolveStudioConstant(asset.images, constants);
    if (!Array.isArray(images)) return isUnresolved(images);
    return images.some((entry: unknown) => {
      const image = resolveStudioConstant(entry, constants);
      if (!isPropertyMap(image)) return isUnresolved(image);
      const imageId = resolveStudioConstant(image.id, constants);
      return imageId === id || isUnresolved(imageId);
    });
  });
}

export function getSimBindingValueError(
  storeKey: string,
  target: Pick<ProjectBindingEntry, 'nodePath' | 'fieldPath'>,
  value: string,
  source?: {
    bundle: JsonUiPackageBundle;
    resolution: CanvasResolution;
    bindings?: readonly Pick<ProjectBindingEntry, 'nodePath' | 'fieldPath' | 'storeKey'>[];
    getAppliedValue?: (key: string) => string | undefined;
    registeredFontIds?: readonly string[];
  },
): string | undefined {
  const { fieldPath, nodePath } = target;
  const trimmed = value.trim();
  const baseField = baseSimBindingField(fieldPath);
  const dimensionKind = DIMENSION_SIM_BINDING_FIELDS.get(baseField);
  const isStyleColor = STYLE_COLOR_BINDING_FIELDS.has(baseField);
  const isGradientDirection = baseField === 'style.bgGradientDirection';
  const enumValues = isGradientDirection
    ? ['none', 'horizontal', 'vertical']
    : FLEXIBLE_SIM_ENUMS.get(baseField);
  if (enumValues && !enumValues.includes(isGradientDirection ? value : normalizeSdkEnum(value))) {
    return `Binding '${storeKey}' on '${nodePath}' has invalid ${fieldPath} value '${value}'. Expected one of ${enumValues.join(', ')}.`;
  }
  let expected: string | undefined;
  if (fieldPath === 'dropdownProps.options' && !parseSimDropdownOptions(value)) {
    expected = 'a JSON array of strings';
  } else if (fieldPath === 'imageProps.recolor' || isStyleColor) {
    const isHexColor = value.length === 7 && /^#[0-9a-f]{6}$/i.test(value);
    const isThemeColor = isStyleColor && value.endsWith('}') && /^\$\{color\.[^{}]+\}$/.test(value);
    if (isStyleColor && value.startsWith('${color.') && !isThemeColor) {
      return `Invalid color reference '${value}' for binding '${storeKey}' on '${nodePath}' (${fieldPath}). Expected a #RRGGBB color or a '\${color.<name>}' theme reference.`;
    }
    // Style bindings can refer to a registered SDK theme. Studio's WASM preview
    // does not register theme assets, so a project preview needs the resolved color.
    if (source && isThemeColor) {
      return `Binding '${storeKey}' on '${nodePath}' (${fieldPath}) cannot resolve '${value}' in the Studio preview. Supply a #RRGGBB color.`;
    }
    if (value !== '' && !isHexColor && !isThemeColor) {
      expected = isStyleColor
        ? "an empty string, a #RRGGBB color or a '${color.*}' theme reference"
        : 'an empty string or a #RRGGBB color';
    }
  } else if (isBooleanSimBindingField(fieldPath)) {
    if (!['true', 'false', '1', '0'].includes(trimmed.toLowerCase())) {
      expected = "a boolean value (expected 'true' or 'false', also accepts '1' or '0')";
    }
  } else if (isIndexSimBindingField(fieldPath)) {
    if (!/^\d+$/.test(trimmed) || !isSimInt32(trimmed)) {
      expected = 'a non-negative integer index (int32)';
    }
  } else if (isIntegerSimBindingField(fieldPath)) {
    const num = Number(trimmed);
    if (!isSimInt32(trimmed)) {
      expected =
        fieldPath === 'rangeProps.value'
          ? 'an int32 integer value'
          : 'an int32 value (expected integer)';
    } else if (fieldPath === 'imageProps.recolorOpacity' && (num < 0 || num > 255)) {
      expected = 'an integer in the range 0..255';
    } else if (fieldPath === 'placement.flexGrow' && num < 0) {
      expected = 'a non-negative integer';
    }
  } else if (dimensionKind) {
    const density = Math.fround(source?.resolution.density ?? 1);
    expected = getSimDimensionError(dimensionKind, trimmed, density > 0 ? density : 1);
  }
  if (expected) {
    return `Binding '${storeKey}' on '${nodePath}' (${fieldPath}) requires ${expected}, got '${value}'`;
  }
  if (source && baseField === 'style.font') {
    if (fieldPath !== 'style.font') {
      return `Binding '${storeKey}' on '${nodePath}' (${fieldPath}): stateStyles and partStyles do not support font`;
    }
    // Older kernels preload these two system fonts. Project fontSet assets are for export.
    if (!(source.registeredFontIds ?? ['default', 'zh_CN']).includes(value)) {
      return `Binding '${storeKey}' on '${nodePath}' (${fieldPath}) has unknown font resource id '${value}'`;
    }
  }
  if (
    source &&
    fieldPath === 'imageProps.src' &&
    !mayHaveSimImageId(source.bundle, source.resolution, value)
  ) {
    return `Binding '${storeKey}' on '${nodePath}' (${fieldPath}) has unknown image resource id '${value}'`;
  }
  if (
    source &&
    (fieldPath === 'dropdownProps.selectedIndex' || fieldPath === 'rollerProps.selectedIndex')
  ) {
    const { bundle, resolution } = source;
    const prop = fieldPath === 'dropdownProps.selectedIndex' ? 'dropdownProps' : 'rollerProps';
    const optionsBinding = source.bindings?.find(
      (binding) => binding.nodePath === nodePath && binding.fieldPath === `${prop}.options`,
    );
    const appliedOptions = optionsBinding && source.getAppliedValue?.(optionsBinding.storeKey);
    let count: number | undefined;
    if (appliedOptions !== undefined) {
      count = parseSimDropdownOptions(appliedOptions)?.length;
    } else {
      const constants = getStudioConstants(bundle, resolution);
      const node = findExpandedNodeInBundle(bundle, nodePath, resolution, constants);
      const props = resolveStudioConstant(node?.[prop], constants);
      const options = isPropertyMap(props) ? props.options : undefined;
      count = getStudioBindingOptionCount(bundle, resolution, options);
    }
    if (count === 0) {
      return `Binding '${storeKey}' on '${nodePath}' (${fieldPath}) has no available options`;
    }
    if (count !== undefined && Number(trimmed) >= count) {
      return `Binding '${storeKey}' on '${nodePath}' (${fieldPath}) index ${Number(trimmed)} is out of range (0..${count - 1})`;
    }
  }
}

type SimBindingWrite = Pick<ProjectBindingEntry, 'nodePath' | 'fieldPath' | 'storeKey'> & {
  payload: string;
};

export function getSimBindingPayloadConflicts(writes: readonly SimBindingWrite[]) {
  const groups = new Map<string, SimBindingWrite[]>();
  for (const write of writes) {
    const key = JSON.stringify([write.nodePath, write.storeKey]);
    const group = groups.get(key);
    if (group) group.push(write);
    else groups.set(key, [write]);
  }

  const errors: Array<{ nodePath: string; fieldPath: string; error: string }> = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [first] = group;
    // The SDK applies one string to every field subscribed to the node's key.
    const boolean = group.find(({ fieldPath }) => isBooleanSimBindingField(fieldPath));
    const integer = group.find(({ fieldPath }) => isIntegerSimBindingField(fieldPath));
    const target = boolean && integer ? boolean : first;
    const conflicting =
      boolean && integer ? integer : group.find((entry) => entry.payload !== first.payload);
    if (conflicting) {
      errors.push({
        nodePath: target.nodePath,
        fieldPath: target.fieldPath,
        error: `Binding '${target.storeKey}' on '${target.nodePath}' has incompatible string payloads for ${target.fieldPath} and ${conflicting.fieldPath}. Assign distinct store keys to these fields.`,
      });
    }
  }
  return errors;
}

export function deriveCompanionTextBindingKey(
  storeKey: string,
  usedKeys?: ReadonlySet<string>,
): string {
  const clean = storeKey.trim();
  if (!clean) return 'value_text';
  const baseCandidate =
    clean.endsWith('_text') || clean.endsWith('Text') ? `${clean}_label` : `${clean}_text`;
  if (!usedKeys || (!usedKeys.has(baseCandidate) && baseCandidate !== clean)) {
    return baseCandidate;
  }
  let suffix = 2;
  let candidate = `${baseCandidate}_${suffix}`;
  while (usedKeys.has(candidate) || candidate === clean) {
    suffix += 1;
    candidate = `${baseCandidate}_${suffix}`;
  }
  return candidate;
}

export function isCompanionTextBindingKey(
  baseNumericKey: string,
  candidateTextKey: string,
): boolean {
  if (!baseNumericKey || !candidateTextKey || baseNumericKey === candidateTextKey) return false;
  return (
    candidateTextKey === `${baseNumericKey}_text` ||
    candidateTextKey === `${baseNumericKey}Text` ||
    candidateTextKey === `${baseNumericKey}_label`
  );
}

export function repairAotBindingTypeConflictInBundle(
  bundle: JsonUiPackageBundle,
  nodePath: string,
  fieldPath: string,
  resolution?: CanvasResolution,
  resolvedDocument?: StudioVisualDocument,
): JsonUiPackageBundle {
  const allBindings = listAllBindingsInBundle(bundle, resolution, resolvedDocument);
  const usedKeys = new Set(allBindings.map((b) => b.storeKey));
  const constants = resolution
    ? getStudioConstants(bundle, resolution)
    : listManifestScopes(bundle)[0].constants;

  // Direct entity node case
  const directNode = findNodeInBundle(bundle, nodePath);
  const binding = allBindings.find((b) => b.nodePath === nodePath && b.fieldPath === fieldPath);
  if (directNode?.bindings && fieldPath in directNode.bindings) {
    const oldKey = resolveStudioString(
      binding?.storeKey ?? directNode.bindings[fieldPath],
      constants,
    );
    if (!oldKey) return bundle;
    const nextKey = deriveCompanionTextBindingKey(oldKey, usedKeys);
    if (nextKey === oldKey) return bundle;
    return updateNodeInBundle(bundle, nodePath, (node) => ({
      ...node,
      bindings: { ...node.bindings, [fieldPath]: nextKey },
    }));
  }

  // Write through the owning templateRef when the binding comes from the master.
  if (!binding) return bundle;
  const oldKey = resolveStudioString(binding.storeKey, constants);
  if (!oldKey) return bundle;
  const nextKey = deriveCompanionTextBindingKey(oldKey, usedKeys);
  const segs = nodePath.split('/').filter(Boolean);
  for (let i = segs.length; i >= 2; i--) {
    const ancestorPath = `/${segs.slice(0, i).join('/')}`;
    const ancestor = findNodeInBundle(bundle, ancestorPath);
    if (ancestor?.type === 'templateRef') {
      const relPath = segs.slice(i).join('/') || '.';
      const existingOvBindings = ((
        ancestor.overrides?.[relPath] as Record<string, unknown> | undefined
      )?.bindings ?? {}) as Record<string, string>;
      return updateTemplateOverrideOnScreen(bundle, ancestorPath, relPath, {
        bindings: { ...existingOvBindings, [fieldPath]: nextKey },
      }, resolution);
    }
  }

  return bundle;
}

/**
 * Generate a standard `fontSet.json` asset for MR !135 `tools/jsonui_codegen` auto-discovery
 * whenever a bundle references built-in `${font.default}` / `${font.zh_CN}` without already
 * declaring an explicit user `fontSet` in `root.json` `assets[]`.
 */
export function buildAutoFontSetForBundle(bundle: JsonUiPackageBundle): {
  type: 'fontSet';
  fonts: Array<{ id: string; kind: 'file'; src: string; languages: string[] }>;
} | null {
  const rootDoc = bundle.files['root.json'] as { assets?: unknown[] } | undefined;
  const rootAssetPaths = new Set<string>(
    Array.isArray(rootDoc?.assets)
      ? rootDoc.assets
          .filter((a): a is string => typeof a === 'string')
          .map((a) => a.replace(/\\/g, '/').replace(/^\/+/, ''))
      : [],
  );

  // Respect any user-supplied fontSet registered in root.json (or inline inside root.json assets)
  if (Array.isArray(rootDoc?.assets)) {
    for (const a of rootDoc.assets) {
      if (a && typeof a === 'object' && (a as { type?: unknown }).type === 'fontSet') {
        return null;
      }
    }
  }
  for (const [relPath, raw] of Object.entries(bundle.files)) {
    const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rootAssetPaths.has(clean)) continue;
    if (raw && typeof raw === 'object' && (raw as { type?: unknown }).type === 'fontSet') {
      return null;
    }
  }

  const manifestAssets = listManifestAssets(bundle);
  const serialized =
    manifestAssets.length > 0
      ? JSON.stringify(manifestAssets.map(({ asset }) => asset))
      : JSON.stringify(bundle.files);
  const usesDefault = serialized.includes('${font.default}');
  const usesZh = serialized.includes('${font.zh_CN}');
  if (!usesDefault && !usesZh) return null;

  const fonts: Array<{ id: string; kind: 'file'; src: string; languages: string[] }> = [];
  if (usesDefault) {
    fonts.push({
      id: 'default',
      kind: 'file',
      src: 'Telex-Regular.ttf',
      languages: ['en'],
    });
  }
  if (usesZh) {
    fonts.push({
      id: 'zh_CN',
      kind: 'file',
      src: 'NotoSansSC-Regular.subset.ttf',
      languages: ['en', 'zh_CN'],
    });
  }
  return { type: 'fontSet', fonts };
}

export function mergeMissingBuiltinFonts(
  existing: unknown,
  generated: NonNullable<ReturnType<typeof buildAutoFontSetForBundle>>,
): unknown {
  let document = existing;
  if (typeof existing === 'string') {
    try {
      document = JSON.parse(existing);
    } catch {
      return existing;
    }
  }
  if (!isPropertyMap(document) || document.type !== 'fontSet') return existing;
  const fonts = document.fonts ?? [];
  if (!Array.isArray(fonts)) return existing;
  const ids = new Set(fonts.map((font) => (isPropertyMap(font) ? font.id : undefined)));
  const additions = generated.fonts.filter(({ id }) => !ids.has(id));
  return additions.length > 0 ? { ...document, fonts: [...fonts, ...additions] } : existing;
}

export const BINDING_FIELDS_BY_WIDGET: Record<string, readonly string[]> = {
  label: ['labelProps.text', 'style.textColor', 'style.bgColor', 'commonProps.hidden'],
  slider: ['rangeProps.value', 'commonProps.disabled', 'commonProps.hidden'],
  arc: ['rangeProps.value', 'style.arcColor', 'commonProps.disabled', 'commonProps.hidden'],
  progressBar: ['rangeProps.value', 'style.bgColor', 'commonProps.hidden'],
  switch: ['toggleProps.checked', 'commonProps.disabled', 'commonProps.hidden'],
  checkbox: [
    'toggleProps.checked',
    'labelProps.text',
    'commonProps.disabled',
    'commonProps.hidden',
  ],
  dropdown: ['dropdownProps.selectedIndex', 'commonProps.disabled', 'commonProps.hidden'],
  button: ['style.bgColor', 'style.borderColor', 'commonProps.disabled', 'commonProps.hidden'],
  image: ['imageProps.src', 'commonProps.hidden'],
  textInput: ['textInputProps.text', 'commonProps.disabled', 'commonProps.hidden'],
  container: ['style.bgColor', 'style.borderColor', 'commonProps.hidden'],
};

// Mirror the SDK's binding.cpp target specs. The Inspector's recommendations above
// are a smaller set chosen for common workflows.
const SDK_BINDING_PROPERTIES = new Map([
  [
    'commonProps',
    new Set([
      'hidden',
      'disabled',
      'clickable',
      'scrollable',
      'pressLock',
      'angle',
      'zoom',
      'pivotX',
      'pivotY',
    ]),
  ],
  [
    'style',
    new Set([
      ...STYLE_COLOR_BINDING_PROPERTIES,
      'bgGradientDirection',
      'font',
      'bgMainStop',
      'bgGradientStop',
      'bgGradientOpacity',
      'borderWidth',
      'radius',
      'padding',
      'paddingLeft',
      'paddingRight',
      'paddingTop',
      'paddingBottom',
      'margin',
      'marginLeft',
      'marginRight',
      'marginTop',
      'marginBottom',
      'shadowWidth',
      'shadowOffsetX',
      'shadowOffsetY',
      'opacity',
      'lineWidth',
      'imageOpacity',
      'imageRecolorOpacity',
      'fontSize',
      'imageFontSize',
      'arcWidth',
      'arcOpacity',
      'arcGradientSegments',
      'arcRounded',
    ]),
  ],
  [
    'layout',
    new Set([
      'type',
      'flexFlow',
      'mainAlign',
      'crossAlign',
      'gap',
      'gridTemplateColumns',
      'gridTemplateRows',
    ]),
  ],
  [
    'placement',
    new Set([
      'mode',
      'width',
      'height',
      'aspectRatio',
      'x',
      'y',
      'align',
      'relativeTo',
      'gridColumn',
      'gridRow',
      'gridColumnSpan',
      'gridRowSpan',
      'alignSelf',
      'flexGrow',
    ]),
  ],
]);

const SDK_WIDGET_BINDING_PROPERTIES = new Map([
  ['labelProps', { widgets: ['label', 'checkbox'], properties: new Set(['text']) }],
  [
    'imageProps',
    {
      widgets: ['image'],
      properties: new Set([
        'src',
        'recolor',
        'recolorOpacity',
        'angle',
        'offsetX',
        'offsetY',
        'zoom',
        'pivotX',
        'pivotY',
      ]),
    },
  ],
  [
    'frameViewProps',
    {
      widgets: ['frameView'],
      properties: new Set(['autoRegisterOutput', 'outputName', 'colorFormat']),
    },
  ],
  [
    'textInputProps',
    {
      widgets: ['textInput'],
      properties: new Set(['text', 'placeholder', 'password', 'multiline', 'maxLength']),
    },
  ],
  [
    'rangeProps',
    {
      widgets: ['slider', 'progressBar', 'arc'],
      properties: new Set(['value', 'min', 'max', 'step']),
    },
  ],
  ['toggleProps', { widgets: ['switch', 'checkbox'], properties: new Set(['checked']) }],
  ['dropdownProps', { widgets: ['dropdown'], properties: new Set(['options', 'selectedIndex']) }],
  ['tableProps', { widgets: ['table'], properties: new Set(['rows', 'columns', 'cells']) }],
  ['lineProps', { widgets: ['line'], properties: new Set(['points']) }],
  [
    'keyboardProps',
    {
      widgets: ['keyboard'],
      properties: new Set(['mode', 'popovers', 'allowedModes', 'iconSize']),
    },
  ],
  ['canvasProps', { widgets: ['canvas'], properties: new Set(['commands']) }],
]);

const SDK_BINDING_STYLE_STATES = new Set([
  'pressed',
  'checked',
  'focused',
  'focusKey',
  'edited',
  'hovered',
  'scrolled',
  'disabled',
  'user1',
  'user2',
  'user3',
  'user4',
]);

export function getCompatibleBindingFields(nodeType: string): string[] {
  const list = BINDING_FIELDS_BY_WIDGET[nodeType];
  if (list) return [...list];
  return ['style.bgColor', 'style.textColor', 'commonProps.hidden', 'commonProps.disabled'];
}

export function getRecommendedBindingField(nodeType: string): string {
  return getCompatibleBindingFields(nodeType)[0] ?? 'commonProps.hidden';
}

export function isBindingFieldCompatible(nodeType: string, fieldPath: string): boolean {
  const [domain, property, ...rest] = fieldPath.split('.');
  if (domain === 'partStyles' || domain === 'stateStyles') {
    const part = /^partStyles\.(?:indicator|knob)\.(.+)$/.exec(fieldPath);
    const state = /^stateStyles\.([^.]+)\.([^.]+)$/.exec(part?.[1] ?? fieldPath);
    if (state && !SDK_BINDING_STYLE_STATES.has(state[1])) return false;
    const field = state?.[2] ?? part?.[1].replace(/^style\./, '');
    return (
      !!field &&
      field !== 'font' &&
      field !== 'fontSize' &&
      SDK_BINDING_PROPERTIES.get('style')!.has(field)
    );
  }
  if (rest.length > 0 || !property) return false;
  if (SDK_BINDING_PROPERTIES.get(domain)?.has(property)) return true;
  const widget = SDK_WIDGET_BINDING_PROPERTIES.get(domain);
  return (
    !!widget?.properties.has(property) &&
    (nodeType === 'templateRef' || widget.widgets.includes(nodeType))
  );
}

export function repairIncompatibleBindingFieldInBundle(
  bundle: JsonUiPackageBundle,
  nodePath: string,
  badFieldPath: string,
): JsonUiPackageBundle {
  return updateNodeInBundle(bundle, nodePath, (node) => {
    if (
      !node.bindings ||
      !Object.hasOwn(node.bindings, badFieldPath) ||
      isBindingFieldCompatible(node.type, badFieldPath)
    )
      return node;
    const storeKey = node.bindings[badFieldPath];
    const nextBindings = { ...node.bindings };
    delete nextBindings[badFieldPath];
    // Pick the first compatible field not already bound so we never clobber an existing valid binding
    const availableField = getCompatibleBindingFields(node.type).find((f) => !(f in nextBindings));
    if (availableField) {
      nextBindings[availableField] = storeKey;
    }
    return { ...node, bindings: nextBindings };
  });
}

const CJK_GLYPH_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/;

export function hasCjkGlyphs(text?: string): boolean {
  return typeof text === 'string' && CJK_GLYPH_RE.test(text);
}

/**
 * Built-in `${font.default}` (Telex-Regular) only carries Latin/ASCII glyphs; Chinese/CJK text
 * requires `${font.zh_CN}` (NotoSansSC) or a custom CJK-capable font.
 */
export function hasFontGlyphMismatch(text?: string, font?: string): boolean {
  if (!hasCjkGlyphs(text)) return false;
  const f = (font ?? '').trim();
  return !f || f === '${font.default}';
}

export interface ActionSourceMeta {
  action: string;
  screenId: string;
  nodePath: string;
  nodeId: string;
  nodeType: string;
  labelText?: string;
}

export interface OverflowFrameInfo {
  path: string;
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  overflowRight: number;
  overflowBottom: number;
  overflowLeft: number;
  overflowTop: number;
}

export interface TemplateDescendantSlotInfo {
  relativePath: string;
  id: string;
  type: string;
  defaultNode: JsonUiNode;
  /** Editable instance overrides, including legacy paths to this same target. */
  override?: Partial<JsonUiNode>;
  fromNestedTemplate?: boolean;
  nestedTemplateId?: string;
  defaultSlotId?: string;
}

export interface StudioTemplateCatalogItem {
  filePath: string;
  id: string;
  asset: JsonUiTemplateAsset;
  descendants: TemplateDescendantSlotInfo[];
  scope?: TemplateLookupScope;
}

export interface StudioConstantToken {
  ref: string;
  keyPath: string;
  value: string | number | boolean;
  isColor: boolean;
}

export type AlignmentKind = 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom';

const KNOWN_NODE_TYPES = new Set([
  'viewScreen',
  'container',
  'label',
  'button',
  'image',
  'frameView',
  'textInput',
  'slider',
  'switch',
  'checkbox',
  'dropdown',
  'progressBar',
  'spinner',
  'arc',
  'line',
  'table',
  'keyboard',
  'canvas',
  'templateRef',
  'slot',
]);

export function areBundlesEqual(a: JsonUiPackageBundle, b: JsonUiPackageBundle): boolean {
  if (a === b) return true;
  const aKeys = Object.keys(a.files).sort();
  const bKeys = Object.keys(b.files).sort();
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i++) {
    if (aKeys[i] !== bKeys[i]) return false;
    const va = a.files[aKeys[i]];
    const vb = b.files[bKeys[i]];
    if (va === vb) continue;
    const sa = typeof va === 'string' ? va : JSON.stringify(va);
    const sb = typeof vb === 'string' ? vb : JSON.stringify(vb);
    if (sa !== sb) return false;
  }
  const aBinKeys = Object.keys(a.binaryAssets ?? {}).sort();
  const bBinKeys = Object.keys(b.binaryAssets ?? {}).sort();
  if (aBinKeys.length !== bBinKeys.length) return false;
  for (let i = 0; i < aBinKeys.length; i++) {
    if (aBinKeys[i] !== bBinKeys[i]) return false;
    const ba = a.binaryAssets?.[aBinKeys[i]];
    const bb = b.binaryAssets?.[bBinKeys[i]];
    if (ba === bb) continue;
    if (typeof ba === 'string' || typeof bb === 'string') {
      if (ba !== bb) return false;
    } else if (ba && bb) {
      if (ba.byteLength !== bb.byteLength) return false;
      for (let j = 0; j < ba.byteLength; j++) {
        if (ba[j] !== bb[j]) return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

function withBinaryAssets(
  files: Record<string, unknown>,
  source: JsonUiPackageBundle,
): JsonUiPackageBundle {
  return source.binaryAssets ? { files, binaryAssets: { ...source.binaryAssets } } : { files };
}

const B64_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64_ALPHA[b0 >>> 2];
    out += B64_ALPHA[((b0 & 3) << 4) | (b1 >>> 4)];
    out += i + 1 < bytes.length ? B64_ALPHA[((b1 & 15) << 2) | (b2 >>> 6)] : '=';
    out += i + 2 < bytes.length ? B64_ALPHA[b2 & 63] : '=';
  }
  return out;
}

export function base64ToUint8Array(input: string): Uint8Array {
  const clean = input.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  // Match atob's alphabet and padding checks in hosts without a native decoder.
  if (clean.length % 4 === 1 || (pad && clean.length % 4 !== 0) ||
      /[^A-Za-z0-9+/]/.test(clean.slice(0, clean.length - pad))) {
    throw new Error('Invalid Base64 data');
  }
  const out = new Uint8Array((clean.length * 3) / 4 - pad);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_ALPHA.indexOf(clean[i]);
    const c1 = B64_ALPHA.indexOf(clean[i + 1]);
    const c2 = B64_ALPHA.indexOf(clean[i + 2]);
    const c3 = B64_ALPHA.indexOf(clean[i + 3]);
    out[p++] = (c0 << 2) | (c1 >> 4);
    if (c2 >= 0 && p < out.length) out[p++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (c3 >= 0 && p < out.length) out[p++] = ((c2 & 3) << 6) | c3;
  }
  return out;
}

export function formatScalarPreservingUnit(
  nextPx: number,
  previousValue: JsonUiScalar | undefined,
  density = 1,
  preferDpWhenConverting = false,
): JsonUiScalar {
  const safeDensity = density > 0 ? density : 1;
  if (typeof previousValue === 'string' && previousValue.trim().toLowerCase().endsWith('dp')) {
    return `${Math.round(nextPx / safeDensity)}dp`;
  }
  if (typeof previousValue === 'number') {
    return Math.round(nextPx);
  }
  if (preferDpWhenConverting) {
    return `${Math.round(nextPx / safeDensity)}dp`;
  }
  return Math.round(nextPx);
}

export function parseScalarPx(value: JsonUiScalar | undefined, density = 1): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value !== 'string') {
    return null;
  }
  const match = value.trim().match(/^(-?\d+(?:\.\d+)?)\s*(dp|px)?$/i);
  if (!match) {
    return null;
  }
  const num = Number.parseFloat(match[1]);
  const unit = (match[2] ?? 'px').toLowerCase();
  return unit === 'dp' ? Math.round(num * (density > 0 ? density : 1)) : Math.round(num);
}

export function listAuthoredBundleAssets(bundle: JsonUiPackageBundle): unknown[] {
  const assets = Object.values(bundle.files);
  const root = bundle.files['root.json'] as
    | { assets?: unknown[]; variants?: Array<{ assets?: unknown[] }> }
    | undefined;
  const collectInline = (entries: unknown) => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) assets.push(entry);
    }
  };
  collectInline(root?.assets);
  if (Array.isArray(root?.variants)) {
    for (const variant of root.variants) collectInline(variant?.assets);
  }
  return assets;
}

export function listAuthoredScreensInBundle(bundle: JsonUiPackageBundle): JsonUiScreenAsset[] {
  return listAuthoredBundleAssets(bundle).filter((asset): asset is JsonUiScreenAsset => {
    const screen = asset as Partial<JsonUiScreenAsset> | undefined;
    return screen?.type === 'viewScreen' && typeof screen.id === 'string';
  });
}

export function assertTemplateCoverage(
  bundle: JsonUiPackageBundle,
  owner: { type: 'screen' | 'template'; id: string; asset?: unknown },
  nodes: readonly JsonUiNode[],
): void {
  const refs = new Set<string>();
  const visit = (node: JsonUiNode) => {
    if (node.type === 'templateRef') refs.add(node.templateId ?? '');
    if (Array.isArray(node.children)) node.children.forEach(visit);
    for (const slot of Object.values(node.slots ?? {})) {
      if (Array.isArray(slot)) slot.forEach(visit);
    }
  };
  nodes.forEach(visit);
  if (refs.size === 0) return;

  for (const { label, assets, constants } of listAssetLoadScopes(bundle, owner.asset)) {
    const available = new Set(
      assets.flatMap((asset) => {
        const template = asset as Partial<JsonUiTemplateAsset>;
        if (template.type !== 'viewTemplate' || typeof template.id !== 'string') return [];
        const id = resolveStudioString(template.id, constants);
        return id ? [id] : [];
      }),
    );
    for (const id of refs) {
      const resolved = resolveStudioString(id, constants);
      if (!resolved || !available.has(resolved)) {
        throw new Error(
          `Template '${id}' is unavailable in ${label} where ${owner.type} '${owner.id}' loads. Register it in every manifest scope that loads this ${owner.type}.`,
        );
      }
    }
  }
}

export function createResolvedScreenDraft(
  bundle: JsonUiPackageBundle,
  screenId: string,
  resolution?: CanvasResolution,
  adoptUnregistered = false,
) {
  let resolved = resolution
    ? resolveStudioAsset(bundle, 'viewScreen', screenId, resolution)
    : screenWithoutCanvas(bundle, screenId);
  let needsRegistration = false;
  if (!resolved && adoptUnregistered) {
    const authored = listAuthoredScreensInBundle(bundle).filter((screen) => screen.id === screenId);
    const candidate = listScreensInBundle(bundle).find(({ screen }) => screen.id === screenId);
    if (
      authored.length === 1 &&
      candidate &&
      !listManifestAssets(bundle).some(({ asset }) => asset === candidate.screen)
    ) {
      resolved = { asset: candidate.screen, location: { filePath: candidate.filePath } };
      needsRegistration = true;
    }
  }
  if (!resolved) return undefined;
  const { asset, location } = resolved;
  // File-based IR operations need a single definition for this screen ID.
  let filePath = 'filePath' in location ? location.filePath : '.studio-screen-draft.json';
  if (!('filePath' in location)) {
    while (Object.hasOwn(bundle.files, filePath)) filePath = `.${filePath}`;
  }
  const files = { ...bundle.files };
  const hiddenFiles: JsonUiPackageBundle['files'] = {};
  for (const entry of listScreensInBundle(bundle)) {
    if (entry.screen.id === screenId && entry.filePath !== filePath) {
      hiddenFiles[entry.filePath] = entry.screen;
      delete files[entry.filePath];
    }
  }
  files[filePath] = asset;

  return {
    asset,
    location,
    authoredAsset: (getStudioAssetAtLocation(bundle, location) ?? asset) as JsonUiScreenAsset,
    filePath,
    needsRegistration,
    variantScoped: location.variantIndex !== undefined,
    sourceBundle: bundle,
    bundle: { ...bundle, files },
    commit(updated: JsonUiPackageBundle): JsonUiPackageBundle {
      const restoredFiles = { ...hiddenFiles, ...updated.files };
      if (!('filePath' in location)) delete restoredFiles[filePath];
      return replaceResolvedStudioAsset(
        { ...updated, files: restoredFiles },
        resolved,
        updated.files[filePath],
      );
    },
  };
}

/** Resolve IDs in the scopes where they are declared. Several registrations
 * of the same file are one owner, unlike two separate inline definitions. */
function screenWithoutCanvas(
  bundle: JsonUiPackageBundle,
  screenId: string,
): ResolvedStudioAsset<JsonUiScreenAsset> | undefined {
  const screens = listAuthoredScreensInBundle(bundle);
  const literal = screens.filter((screen) => screen.id === screenId);
  const ambiguous = () => new Error(
    `Cannot identify a unique definition for screen "${screenId}". Specify the canvas resolution.`,
  );
  if (literal.length > 1) throw ambiguous();
  if (!screens.some((screen) => screen.id.includes('${'))) {
    const entry = listManifestAssets(bundle).find(({ asset }) => asset === literal[0]);
    return entry && { asset: literal[0], location: entry.location };
  }
  const { scopes, truncated } = listManifestValidationScopes(bundle);
  if (truncated) throw ambiguous();
  let owner: ResolvedStudioAsset<JsonUiScreenAsset> | undefined;
  for (const { entries, constants } of scopes) {
    for (const { asset, location } of entries) {
      const screen = asset as Partial<JsonUiScreenAsset>;
      if (screen.type !== 'viewScreen' || typeof screen.id !== 'string') continue;
      const id = resolveStudioString(screen.id, constants);
      if (!id) throw ambiguous();
      if (id !== screenId) continue;
      if (owner && !sameAssetDefinition(owner.location, location)) throw ambiguous();
      if (screen.id !== id && literal.length) throw ambiguous();
      owner = {
        asset: { ...screen, type: 'viewScreen', id },
        location: screen.id === id ? location : { ...location, authoredId: screen.id },
      };
    }
  }
  const authoredId = owner?.location.authoredId;
  if (owner && authoredId && scopesForAsset(scopes, owner.location).some(
    ({ constants }) => resolveStudioString(authoredId, constants) !== screenId,
  )) throw ambiguous();
  return owner;
}

function screenDraftForEdit(
  bundle: JsonUiPackageBundle,
  screenId: string,
  resolution?: CanvasResolution,
) {
  // Legacy file bundles without a manifest are editable without a canvas.
  const draft = createResolvedScreenDraft(bundle, screenId, resolution, !resolution);
  if (!draft) throw new Error(`Screen "${screenId}" is not active at this canvas resolution.`);
  return draft;
}

export function createActiveScreensDraft(
  bundle: JsonUiPackageBundle,
  resolution: CanvasResolution,
) {
  const drafts: Array<NonNullable<ReturnType<typeof createResolvedScreenDraft>>> = [];
  const screenIds = new Set([
    ...listResolvedStudioAssets(bundle, 'viewScreen', resolution).map(({ asset }) => asset.id),
    ...listAuthoredScreensInBundle(bundle)
      .map(({ id }) => id)
      .filter((id) => !id.includes('${')),
  ]);
  const inactiveScreenIds = new Set<string>();
  let projected = bundle;
  for (const id of screenIds) {
    const draft = createResolvedScreenDraft(projected, id, resolution);
    if (draft) {
      drafts.push(draft);
      projected = draft.bundle;
    } else {
      inactiveScreenIds.add(id);
    }
  }
  const files = { ...projected.files };
  for (const entry of listScreensInBundle(projected)) {
    if (inactiveScreenIds.has(entry.screen.id)) delete files[entry.filePath];
  }
  return {
    bundle: { ...projected, files },
    commit(updated: JsonUiPackageBundle) {
      const restored = drafts.reduceRight((next, draft) => draft.commit(next), updated);
      return { ...restored, files: { ...bundle.files, ...restored.files } };
    },
  };
}

export function buildConstantCandidatesMap(bundle: JsonUiPackageBundle): Map<string, unknown[]> {
  const candidates = new Map<string, unknown[]>();
  const indexData = (data: unknown, prefix = '') => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    for (const [key, value] of Object.entries(data)) {
      const path = prefix ? `${prefix}.${key}` : key;
      const existing = candidates.get(path);
      if (existing) existing.push(value);
      else candidates.set(path, [value]);
      indexData(value, path);
    }
  };
  for (const asset of listAuthoredBundleAssets(bundle)) {
    const constant = asset as { type?: string; data?: unknown } | undefined;
    if (constant?.type === 'constant') indexData(constant.data);
  }
  return candidates;
}

export function resolveTemplateIdCandidates(
  value: unknown,
  constants: ReadonlyMap<string, unknown[]>,
): { ids: Set<string>; unresolved: boolean } {
  const ids = new Set<string>();
  const visiting = new Set<string>();
  const visit = (candidate: unknown): boolean => {
    if (typeof candidate !== 'string' || !candidate) return false;
    if (!candidate.includes('${')) {
      ids.add(candidate);
      return true;
    }
    const path = getConstantReferencePath(candidate);
    const values = path && constants.get(path);
    if (!path || !values?.length || visiting.has(path)) return false;
    visiting.add(path);
    let resolved = true;
    for (const nested of values) {
      if (!visit(nested)) resolved = false;
    }
    visiting.delete(path);
    return resolved;
  };
  const resolved = visit(value);
  return { ids, unresolved: !resolved };
}

export function listScreensInBundle(bundle: JsonUiPackageBundle): Array<{
  filePath: string;
  screen: JsonUiScreenAsset;
}> {
  const result: Array<{ filePath: string; screen: JsonUiScreenAsset }> = [];
  for (const [filePath, raw] of Object.entries(bundle.files)) {
    if (
      raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      (raw as { type?: string }).type === 'viewScreen' &&
      typeof (raw as { id?: string }).id === 'string'
    ) {
      result.push({ filePath, screen: raw as JsonUiScreenAsset });
    }
  }
  return result;
}

function getNodeSlotMaps(node: JsonUiNode | undefined): Array<Record<string, JsonUiNode[]>> {
  if (!node || typeof node !== 'object') return [];
  const maps: Array<Record<string, JsonUiNode[]>> = [];
  if (node.slots && typeof node.slots === 'object') {
    maps.push(node.slots);
  }
  const tplSlots = (node.templateRef as { slots?: Record<string, JsonUiNode[]> } | undefined)
    ?.slots;
  if (tplSlots && typeof tplSlots === 'object') {
    maps.push(tplSlots);
  }
  return maps;
}

function collectDirectChildAndSlotNodes(node: JsonUiNode | undefined): JsonUiNode[] {
  if (!node || typeof node !== 'object') return [];
  const result: JsonUiNode[] = [...(Array.isArray(node.children) ? node.children : [])];
  for (const slotMap of getNodeSlotMaps(node)) {
    for (const list of Object.values(slotMap)) {
      if (Array.isArray(list)) result.push(...list);
    }
  }
  return result;
}

export function buildScreenLayerTree(screen: JsonUiScreenAsset): StudioTreeItem {
  const rootNodeChildren = screen.node ? collectDirectChildAndSlotNodes(screen.node) : [];
  const legacyChildren = Array.isArray(screen.children) ? screen.children : [];
  const rootChildrenSource: JsonUiNode[] = [...rootNodeChildren];
  if (legacyChildren.length > 0) {
    const seenObjs = new Set(rootNodeChildren);
    const seenIds = new Set(
      rootNodeChildren.map((c) => (typeof c?.id === 'string' && c.id ? c.id : '')).filter(Boolean),
    );
    for (const child of legacyChildren) {
      if (seenObjs.has(child)) continue;
      if (typeof child?.id === 'string' && child.id && seenIds.has(child.id)) continue;
      rootChildrenSource.push(child);
    }
  }
  const rootPath = `/${screen.id}`;

  function walk(node: JsonUiNode, parentPath: string, depth: number): StudioTreeItem {
    const id = node.id || 'unnamed';
    const currentPath = `${parentPath}/${id}`;
    const childNodes = collectDirectChildAndSlotNodes(node);
    return {
      path: currentPath,
      parentPath,
      id,
      type: node.type,
      depth,
      node,
      children: childNodes.map((child) => walk(child, currentPath, depth + 1)),
    };
  }

  return {
    path: rootPath,
    parentPath: '',
    id: screen.id,
    type: 'viewScreen',
    depth: 0,
    node: screen.node ?? (screen as unknown as JsonUiNode),
    children: rootChildrenSource.map((child) => walk(child, rootPath, 1)),
  };
}

export function buildLayerPathMap(root: StudioTreeItem | null): Map<string, StudioTreeItem> {
  const map = new Map<string, StudioTreeItem>();
  if (!root) return map;
  const visit = (item: StudioTreeItem) => {
    map.set(item.path, item);
    for (const child of item.children) {
      visit(child);
    }
  };
  visit(root);
  return map;
}

export function resolveAuthoredPath(
  rawFramePath: string,
  layerMap: Map<string, StudioTreeItem>,
  sidecarMeta?: StudioSidecarMeta,
): string | null {
  const segments = rawFramePath.split('/').filter(Boolean);
  // Check from root down: if any ancestor is hidden or locked, this hit branch is non-interactive on canvas
  for (let i = 1; i <= segments.length; i++) {
    const ancestorPath = `/${segments.slice(0, i).join('/')}`;
    const item = layerMap.get(ancestorPath);
    if (item?.node.commonProps?.hidden) {
      return null;
    }
    if (i > 1 && sidecarMeta?.nodes[ancestorPath]?.locked) {
      return null;
    }
  }

  for (let len = segments.length; len >= 1; len--) {
    const candidate = `/${segments.slice(0, len).join('/')}`;
    if (!layerMap.has(candidate)) continue;
    if (sidecarMeta?.nodes[candidate]?.locked) continue;
    return candidate;
  }
  return null;
}

export function canNodeAcceptChildren(nodeType: string): boolean {
  return nodeType === 'viewScreen' || nodeType === 'container' || nodeType === 'button';
}

export function findEditableTextTargetPath(
  bundle: JsonUiPackageBundle,
  targetPath: string,
  resolution?: CanvasResolution,
): { path: string; currentText: string } | null {
  const node = findNodeInBundle(bundle, targetPath, resolution);
  if (!node) return null;
  if (node.type === 'label' || node.type === 'checkbox') {
    return { path: targetPath, currentText: node.labelProps?.text ?? '' };
  }
  if (node.type === 'button' && Array.isArray(node.children)) {
    const labelChild = node.children.find((c) => c.type === 'label' && c.id);
    if (labelChild && labelChild.id) {
      return {
        path: `${targetPath}/${labelChild.id}`,
        currentText: labelChild.labelProps?.text ?? '',
      };
    }
  }
  return null;
}

export function findNodeInBundle(
  bundle: JsonUiPackageBundle,
  targetPath: string,
  resolution?: CanvasResolution,
): JsonUiNode | null {
  const segments = targetPath.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  const screenId = segments[0];
  const screen = resolution
    ? resolveStudioAsset(bundle, 'viewScreen', screenId, resolution, { omitAmbiguous: true })?.asset
    : listScreensInBundle(bundle).find((entry) => entry.screen.id === screenId)?.screen;
  if (!screen) return null;
  const tree = buildScreenLayerTree(screen);
  return buildLayerPathMap(tree).get(targetPath)?.node ?? null;
}

export function updateNodeInBundle(
  bundle: JsonUiPackageBundle,
  targetPath: string,
  updater: (current: JsonUiNode) => JsonUiNode,
): JsonUiPackageBundle {
  const segments = targetPath.split('/').filter(Boolean);
  if (segments.length === 0) return bundle;
  const screenId = segments[0];

  const nextFiles: Record<string, unknown> = { ...bundle.files };
  for (const [filePath, raw] of Object.entries(bundle.files)) {
    if (
      !raw ||
      typeof raw !== 'object' ||
      (raw as { type?: string }).type !== 'viewScreen' ||
      (raw as { id?: string }).id !== screenId
    ) {
      continue;
    }

    const screenClone = structuredClone(raw) as JsonUiScreenAsset;
    if (segments.length === 1) {
      if (screenClone.node) {
        screenClone.node = updater(screenClone.node);
        nextFiles[filePath] = screenClone;
      } else {
        const updatedRoot = updater(screenClone as unknown as JsonUiNode);
        nextFiles[filePath] = { ...updatedRoot, type: 'viewScreen', id: screenId };
      }
      break;
    }

    const mutateChildren = (children: JsonUiNode[] | undefined, idx: number): boolean => {
      if (!Array.isArray(children)) return false;
      const wantedId = segments[idx];
      for (let i = 0; i < children.length; i++) {
        const candidate = children[i];
        if (candidate.id !== wantedId) continue;
        if (idx === segments.length - 1) {
          children[i] = updater(candidate);
          return true;
        }
        if (mutateChildren(candidate.children, idx + 1)) return true;
        for (const slotMap of getNodeSlotMaps(candidate)) {
          for (const slotChildren of Object.values(slotMap)) {
            if (mutateChildren(slotChildren, idx + 1)) return true;
          }
        }
        return false;
      }
      return false;
    };

    const rootChildren = screenClone.node ? screenClone.node.children : screenClone.children;
    let mutated = mutateChildren(rootChildren, 1);
    if (!mutated && screenClone.node) {
      for (const slotMap of getNodeSlotMaps(screenClone.node)) {
        for (const slotChildren of Object.values(slotMap)) {
          if (mutateChildren(slotChildren, 1)) {
            mutated = true;
            break;
          }
        }
        if (mutated) break;
      }
    }
    nextFiles[filePath] = screenClone;
    break;
  }

  return withBinaryAssets(nextFiles, bundle);
}

function readEffectivePlacementForMove(
  node: JsonUiNode,
  templatesById: Map<string, JsonUiTemplateAsset>,
  previewOnly = false,
): JsonUiNode['placement'] {
  if (node.type === 'templateRef') {
    const rootOv = (node.overrides?.['.']?.placement ?? node.overrides?.['']?.placement) as
      | JsonUiNode['placement']
      | undefined;
    const tplPlacement = node.templateId
      ? templatesById.get(node.templateId)?.node.placement
      : undefined;
    if (previewOnly && (typeof tplPlacement === 'string' || typeof rootOv === 'string'))
      return undefined;
    return mergeObjectPatch(tplPlacement, rootOv ?? {}, 'placement');
  }
  if (previewOnly && typeof node.placement === 'string') return undefined;
  assertObjectPatchable(node.placement, 'placement');
  return node.placement ?? {};
}

function writeNodePlacementRespectingTemplateRef(
  node: JsonUiNode,
  nextPlacement: JsonUiNode['placement'],
): JsonUiNode {
  if (node.type === 'templateRef') {
    const prevOverrides = node.overrides ?? {};
    const prevRoot = prevOverrides['.'] ?? prevOverrides[''] ?? {};
    assertObjectPatchable(prevOverrides, 'overrides');
    assertObjectPatchable(prevRoot, 'overrides at template root');
    return {
      ...node,
      overrides: {
        ...prevOverrides,
        '.': {
          ...prevRoot,
          placement: nextPlacement,
        },
      },
    };
  }
  return {
    ...node,
    placement: nextPlacement,
  };
}

export function applyFreeMoveToBundle(
  bundle: JsonUiPackageBundle,
  moves: Array<{
    path: string;
    nextLocalX: number;
    nextLocalY: number;
    deltaX: number;
    deltaY: number;
  }>,
  density = 1,
): JsonUiPackageBundle {
  const templatesById = new Map(listTemplatesInBundle(bundle).map((t) => [t.id, t.asset]));
  let current = bundle;
  for (const move of moves) {
    current = updateNodeInBundle(current, move.path, (node) => {
      const prevPlacement = readEffectivePlacementForMove(node, templatesById) ?? {};
      if (prevPlacement.mode === 'relative') {
        const baseOffsetX = parseScalarPx(prevPlacement.x, density) ?? 0;
        const baseOffsetY = parseScalarPx(prevPlacement.y, density) ?? 0;
        return writeNodePlacementRespectingTemplateRef(node, {
          ...prevPlacement,
          x: formatScalarPreservingUnit(baseOffsetX + move.deltaX, prevPlacement.x, density),
          y: formatScalarPreservingUnit(baseOffsetY + move.deltaY, prevPlacement.y, density),
        });
      }

      return writeNodePlacementRespectingTemplateRef(node, {
        ...prevPlacement,
        mode: 'absolute',
        x: formatScalarPreservingUnit(move.nextLocalX, prevPlacement.x, density),
        y: formatScalarPreservingUnit(move.nextLocalY, prevPlacement.y, density),
      });
    });
  }
  return current;
}

export function applyResizeToBundle(
  bundle: JsonUiPackageBundle,
  params: {
    path: string;
    parentLayoutType: 'none' | 'flex' | 'grid';
    parentFlexFlow?: 'row' | 'column' | 'rowWrap' | 'columnWrap';
    nextLocalX: number;
    nextLocalY: number;
    nextWidth: number;
    nextHeight: number;
    deltaCenterX: number;
    deltaCenterY: number;
    changeX: boolean;
    changeY: boolean;
    changeWidth: boolean;
    changeHeight: boolean;
    density?: number;
  },
): JsonUiPackageBundle {
  const density = params.density ?? 1;
  const templatesById = new Map(listTemplatesInBundle(bundle).map((t) => [t.id, t.asset]));

  return updateNodeInBundle(bundle, params.path, (node) => {
    const prev = readEffectivePlacementForMove(node, templatesById) ?? {};
    const nextPlacement = { ...prev };

    const preferDp =
      (typeof prev.width === 'string' && prev.width.endsWith('dp')) ||
      (typeof prev.height === 'string' && prev.height.endsWith('dp'));

    if (params.changeWidth) {
      nextPlacement.width = formatScalarPreservingUnit(
        Math.max(4, params.nextWidth),
        prev.width,
        density,
        preferDp,
      );
    }
    if (params.changeHeight) {
      nextPlacement.height = formatScalarPreservingUnit(
        Math.max(4, params.nextHeight),
        prev.height,
        density,
        preferDp,
      );
    }

    if (params.parentLayoutType === 'none') {
      if (prev.mode === 'relative') {
        if (params.changeX || params.changeWidth) {
          const baseX = parseScalarPx(prev.x, density) ?? 0;
          nextPlacement.x = formatScalarPreservingUnit(
            baseX + params.deltaCenterX,
            prev.x,
            density,
          );
        }
        if (params.changeY || params.changeHeight) {
          const baseY = parseScalarPx(prev.y, density) ?? 0;
          nextPlacement.y = formatScalarPreservingUnit(
            baseY + params.deltaCenterY,
            prev.y,
            density,
          );
        }
      } else {
        nextPlacement.mode = 'absolute';
        if (params.changeX || prev.x === undefined) {
          nextPlacement.x = formatScalarPreservingUnit(params.nextLocalX, prev.x, density);
        }
        if (params.changeY || prev.y === undefined) {
          nextPlacement.y = formatScalarPreservingUnit(params.nextLocalY, prev.y, density);
        }
      }
    } else if (params.parentLayoutType === 'flex') {
      const isRow = params.parentFlexFlow === 'row' || params.parentFlexFlow === 'rowWrap';
      if ((isRow && params.changeWidth) || (!isRow && params.changeHeight)) {
        if (nextPlacement.flexGrow && nextPlacement.flexGrow > 0) {
          nextPlacement.flexGrow = 0;
        }
      }
    }

    return writeNodePlacementRespectingTemplateRef(node, nextPlacement);
  });
}

export function reorderChildInBundle(
  bundle: JsonUiPackageBundle,
  parentPath: string,
  childId: string,
  targetInsertIndex: number,
): JsonUiPackageBundle {
  return updateNodeInBundle(bundle, parentPath, (parentNode) => {
    const children = Array.isArray(parentNode.children) ? [...parentNode.children] : [];
    const fromIndex = children.findIndex((c) => c.id === childId);
    if (fromIndex < 0) return parentNode;

    const clampedInsert = Math.max(0, Math.min(children.length, targetInsertIndex));
    if (clampedInsert === fromIndex || clampedInsert === fromIndex + 1) {
      return parentNode;
    }

    const [moved] = children.splice(fromIndex, 1);
    const finalIndex = clampedInsert > fromIndex ? clampedInsert - 1 : clampedInsert;
    children.splice(finalIndex, 0, moved);
    return {
      ...parentNode,
      children,
    };
  });
}

function stripRelativePlacementForMode(
  child: JsonUiNode,
  placement: NonNullable<JsonUiNode['placement']>,
  templatesById: Map<string, JsonUiTemplateAsset>,
): NonNullable<JsonUiNode['placement']> {
  const { relativeTo: _rel, align: _align, offsetX: _ox, offsetY: _oy, ...rest } = placement;
  const cleaned: NonNullable<JsonUiNode['placement']> = { ...rest };
  if (child.type === 'templateRef') {
    const masterRel = templatesById.get(child.templateId ?? '')?.node?.placement?.relativeTo;
    if (typeof masterRel === 'string' && masterRel.trim().length > 0) {
      cleaned.relativeTo = '';
    }
  }
  return cleaned;
}

export function convertContainerLayoutMode(
  bundle: JsonUiPackageBundle,
  containerPath: string,
  nextLayoutType: 'none' | 'flex' | 'grid',
  frameByPath: Map<string, WasmResolvedFrame>,
  density = 1,
  targetFlexFlow?: JsonUiLayout['flexFlow'],
): JsonUiPackageBundle {
  const templatesById = new Map(listTemplatesInBundle(bundle).map((t) => [t.id, t.asset]));

  return updateNodeInBundle(bundle, containerPath, (container) => {
    assertObjectPatchable(container.layout, 'layout');
    const prevLayoutType = container.layout?.type ?? 'none';
    if (prevLayoutType === nextLayoutType) {
      return container;
    }

    const children = Array.isArray(container.children) ? [...container.children] : [];
    let nextChildren = children;

    if (nextLayoutType === 'none') {
      nextChildren = children.map((child) => {
        const childPath = `${containerPath}/${child.id ?? ''}`;
        const f = frameByPath.get(childPath);
        if (!f) return child;
        const prevPl = readEffectivePlacementForMove(child, templatesById) ?? {};
        return writeNodePlacementRespectingTemplateRef(
          child,
          stripRelativePlacementForMode(
            child,
            {
              ...prevPl,
              mode: 'absolute',
              x: formatScalarPreservingUnit(f.localX, prevPl.x, density),
              y: formatScalarPreservingUnit(f.localY, prevPl.y, density),
              width: formatScalarPreservingUnit(f.width, prevPl.width, density, true),
              height: formatScalarPreservingUnit(f.height, prevPl.height, density, true),
              flexGrow: 0,
            },
            templatesById,
          ),
        );
      });
    } else if (nextLayoutType === 'flex' && prevLayoutType === 'none') {
      const flow = targetFlexFlow ?? container.layout?.flexFlow ?? 'column';
      const isRow = flow === 'row' || flow === 'rowWrap';
      nextChildren = [...children]
        .sort((a, b) => {
          const fa = frameByPath.get(`${containerPath}/${a.id ?? ''}`);
          const fb = frameByPath.get(`${containerPath}/${b.id ?? ''}`);
          if (!fa || !fb) return 0;
          return isRow ? fa.x - fb.x : fa.y - fb.y;
        })
        .map((child) => {
          const prevPl = readEffectivePlacementForMove(child, templatesById) ?? {};
          return writeNodePlacementRespectingTemplateRef(
            child,
            stripRelativePlacementForMode(
              child,
              {
                ...prevPl,
                mode: 'flow',
              },
              templatesById,
            ),
          );
        });
    } else if (nextLayoutType === 'grid') {
      const existingCols = container.layout?.gridTemplateColumns;
      const colCount =
        Array.isArray(existingCols) && existingCols.length > 0 ? existingCols.length : 2;
      nextChildren = children.map((child, idx) => {
        const prevPl = readEffectivePlacementForMove(child, templatesById) ?? {};
        return writeNodePlacementRespectingTemplateRef(
          child,
          stripRelativePlacementForMode(
            child,
            {
              ...prevPl,
              mode: 'flow',
              gridColumn: prevPl.gridColumn ?? idx % colCount,
              gridRow: prevPl.gridRow ?? Math.floor(idx / colCount),
              gridColumnSpan: Math.max(1, prevPl.gridColumnSpan ?? 1),
              gridRowSpan: Math.max(1, prevPl.gridRowSpan ?? 1),
              alignSelf: prevPl.alignSelf ?? 'stretch',
            },
            templatesById,
          ),
        );
      });
    }

    const defaultGridCols =
      nextLayoutType === 'grid' &&
      (!Array.isArray(container.layout?.gridTemplateColumns) ||
        container.layout.gridTemplateColumns.length === 0)
        ? ['match', 'match']
        : undefined;
    const defaultGridRows =
      nextLayoutType === 'grid' &&
      (!Array.isArray(container.layout?.gridTemplateRows) ||
        container.layout.gridTemplateRows.length === 0)
        ? Array.from(
            { length: Math.max(1, Math.ceil(Math.max(1, nextChildren.length) / 2)) },
            () => 'wrap',
          )
        : undefined;

    return {
      ...container,
      layout: {
        ...container.layout,
        type: nextLayoutType,
        ...(nextLayoutType === 'flex'
          ? {
              flexFlow: targetFlexFlow ?? container.layout?.flexFlow ?? 'column',
              ...(container.layout?.gap === undefined ? { gap: '8dp' } : {}),
            }
          : {}),
        ...(nextLayoutType === 'grid' && !container.layout?.gap ? { gap: '8dp' } : {}),
        ...(defaultGridCols ? { gridTemplateColumns: defaultGridCols } : {}),
        ...(defaultGridRows ? { gridTemplateRows: defaultGridRows } : {}),
      },
      children: nextChildren,
    };
  });
}

export function collectUsedActionsInBundle(
  bundle: JsonUiPackageBundle,
  resolution?: CanvasResolution,
  screenDraft?: Pick<
    NonNullable<ReturnType<typeof createResolvedScreenDraft>>,
    'sourceBundle' | 'asset' | 'authoredAsset' | 'filePath'
  >,
): Set<string> {
  const actions = new Set<string>();
  const collectEvents = (events: unknown) => {
    if (!Array.isArray(events)) return;
    for (const ev of events) {
      if (ev && typeof (ev as { action?: unknown }).action === 'string') {
        const act = String((ev as { action: string }).action).trim();
        if (act) actions.add(act);
      }
    }
  };
  const walk = (node: JsonUiNode | undefined) => {
    if (!node || typeof node !== 'object') return;
    collectEvents(node.events);
    if (node.overrides && typeof node.overrides === 'object') {
      for (const ov of Object.values(node.overrides)) {
        if (ov && typeof ov === 'object') {
          collectEvents((ov as { events?: unknown }).events);
        }
      }
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) walk(ch);
    }
    if (node.slots && typeof node.slots === 'object') {
      for (const slotChildren of Object.values(node.slots)) {
        if (Array.isArray(slotChildren)) {
          for (const ch of slotChildren) walk(ch);
        }
      }
    }
  };
  const assets = screenDraft
    ? [
        ...listCoLoadableManifestAssets(screenDraft.sourceBundle, screenDraft.authoredAsset).filter(
          (asset) => {
            if (asset === screenDraft.authoredAsset) return false;
            // A valid expanded document has at most one definition for a screen ID.
            const entry = asset as Partial<JsonUiScreenAsset> | undefined;
            return entry?.type !== 'viewScreen' || entry.id !== screenDraft.asset.id;
          },
        ),
        bundle.files[screenDraft.filePath],
      ]
    : resolution
      ? [
          ...listResolvedStudioAssets(bundle, 'viewScreen', resolution),
          ...listResolvedStudioAssets(bundle, 'viewTemplate', resolution),
        ].map(({ asset }) => asset)
      : listAuthoredBundleAssets(bundle);
  for (const asset of new Set(assets)) {
    const entry = asset as Partial<JsonUiScreenAsset | JsonUiTemplateAsset> | undefined;
    if (typeof entry?.id !== 'string') continue;
    if (entry.type === 'viewScreen') walk(entry.node ?? (entry as JsonUiNode));
    if (entry.type === 'viewTemplate') walk(entry.node);
  }
  return actions;
}

function dedupeClonedSubtreeActions(
  node: JsonUiNode,
  usedActions: Set<string>,
  actionRemap?: Map<string, string[]>,
): JsonUiNode {
  const copy = structuredClone(node);
  const dedupeEventList = (events: JsonUiEventBinding[]): JsonUiEventBinding[] =>
    events.map((ev) => {
      if (!ev || typeof ev.action !== 'string' || !ev.action.trim()) return ev;
      const orig = ev.action.trim();
      if (!usedActions.has(orig)) {
        usedActions.add(orig);
        return ev;
      }
      // Strip trailing _2/_3 numeric suffix so repeated copies produce foo_2, foo_3 instead of foo_2_2_2
      const rootBase = orig.replace(/_\d+$/, '') || orig;
      let suffix = 2;
      let candidate = `${rootBase}_${suffix}`;
      while (usedActions.has(candidate)) {
        suffix++;
        candidate = `${rootBase}_${suffix}`;
      }
      usedActions.add(candidate);
      if (actionRemap) {
        const list = actionRemap.get(orig) ?? [];
        list.push(candidate);
        actionRemap.set(orig, list);
      }
      return { ...ev, action: candidate };
    });

  const visit = (cur: JsonUiNode) => {
    if (Array.isArray(cur.events)) {
      cur.events = dedupeEventList(cur.events);
    }
    if (cur.overrides && typeof cur.overrides === 'object') {
      for (const ov of Object.values(cur.overrides)) {
        if (ov && typeof ov === 'object' && Array.isArray((ov as { events?: unknown }).events)) {
          (ov as { events: JsonUiEventBinding[] }).events = dedupeEventList(
            (ov as { events: JsonUiEventBinding[] }).events,
          );
        }
      }
    }
    if (Array.isArray(cur.children)) {
      for (const ch of cur.children) visit(ch);
    }
    if (cur.slots && typeof cur.slots === 'object') {
      for (const slotChildren of Object.values(cur.slots)) {
        if (Array.isArray(slotChildren)) {
          for (const ch of slotChildren) visit(ch);
        }
      }
    }
  };
  visit(copy);
  return copy;
}

export interface SkippedCopiedFlowRoute {
  sourceScreenId: string;
  oldAction: string;
  newAction: string;
  targetScreenId: string;
}

export function duplicateNodeInBundle(
  bundle: JsonUiPackageBundle,
  targetPath: string,
  parentLayoutType: 'none' | 'flex' | 'grid' = 'none',
  offsetPx = 16,
  density = 1,
): {
  bundle: JsonUiPackageBundle;
  newPath: string | null;
  dedupedActionsCount: number;
  skippedFlowRoutes: SkippedCopiedFlowRoute[];
} {
  const segments = targetPath.split('/').filter(Boolean);
  if (segments.length < 2) {
    return { bundle, newPath: null, dedupedActionsCount: 0, skippedFlowRoutes: [] };
  }
  const sourceScreenId = segments[0];
  const childId = segments[segments.length - 1];
  const parentPath = `/${segments.slice(0, -1).join('/')}`;
  const templatesById = new Map(listTemplatesInBundle(bundle).map((t) => [t.id, t.asset]));
  const usedActions = collectUsedActionsInBundle(bundle);
  const actionRemap = new Map<string, string[]>();

  const manifestScopesForDup = listManifestScopes(bundle);
  const dupConstantSets: Array<Record<string, unknown> | undefined> = [
    ...(manifestScopesForDup.length > 0
      ? manifestScopesForDup.map((s) => s.constants)
      : [getStudioConstants(bundle, { width: 480, height: 480, density })]),
    ...collectRawConstantMaps(bundle),
  ];

  let createdPath: string | null = null;
  const nextBundle = updateNodeInBundle(bundle, parentPath, (parentNode) => {
    const allSiblings = collectDirectChildAndSlotNodes(parentNode);
    const existingIds = new Set<string>();
    for (const sib of allSiblings) {
      if (!sib?.id) continue;
      existingIds.add(sib.id);
      for (const constants of dupConstantSets) {
        const resolved = resolveConstantChain(sib.id, constants);
        if (resolved) existingIds.add(resolved);
      }
    }

    let sourceContainerKind: 'children' | 'slots' | 'templateRefSlots' | null = null;
    let sourceSlotName = '';
    let sourceList: JsonUiNode[] = [];
    let idx = -1;

    if (Array.isArray(parentNode.children)) {
      const childIdx = parentNode.children.findIndex((c) => c.id === childId);
      if (childIdx >= 0) {
        sourceContainerKind = 'children';
        sourceList = [...parentNode.children];
        idx = childIdx;
      }
    }
    if (idx < 0 && parentNode.slots && typeof parentNode.slots === 'object') {
      for (const [slotName, slotItems] of Object.entries(parentNode.slots)) {
        if (!Array.isArray(slotItems)) continue;
        const slotIdx = slotItems.findIndex((c) => c.id === childId);
        if (slotIdx >= 0) {
          sourceContainerKind = 'slots';
          sourceSlotName = slotName;
          sourceList = [...slotItems];
          idx = slotIdx;
          break;
        }
      }
    }
    const parentTplRef = parentNode.templateRef as
      | { slots?: Record<string, JsonUiNode[]>; [k: string]: unknown }
      | undefined;
    if (idx < 0 && parentTplRef?.slots && typeof parentTplRef.slots === 'object') {
      for (const [slotName, slotItems] of Object.entries(parentTplRef.slots)) {
        if (!Array.isArray(slotItems)) continue;
        const slotIdx = slotItems.findIndex((c) => c.id === childId);
        if (slotIdx >= 0) {
          sourceContainerKind = 'templateRefSlots';
          sourceSlotName = slotName;
          sourceList = [...slotItems];
          idx = slotIdx;
          break;
        }
      }
    }
    if (idx < 0 || !sourceContainerKind) return parentNode;

    const rootId = childId.replace(/_copy(?:_\d+)?$/, '') || childId;
    let candidateId = `${rootId}_copy`;
    let suffix = 2;
    while (existingIds.has(candidateId)) {
      candidateId = `${rootId}_copy_${suffix++}`;
    }

    let cloned = dedupeClonedSubtreeActions(sourceList[idx], usedActions, actionRemap);
    cloned.id = candidateId;
    if (parentLayoutType === 'none') {
      const pl = readEffectivePlacementForMove(cloned, templatesById) ?? {};
      const curX = parseScalarPx(pl.x, density) ?? 0;
      const curY = parseScalarPx(pl.y, density) ?? 0;
      cloned = writeNodePlacementRespectingTemplateRef(cloned, {
        ...pl,
        mode: pl.mode ?? 'absolute',
        x: formatScalarPreservingUnit(curX + offsetPx, pl.x, density),
        y: formatScalarPreservingUnit(curY + offsetPx, pl.y, density),
      });
    }

    sourceList.splice(idx + 1, 0, cloned);
    createdPath = `${parentPath}/${candidateId}`;
    if (sourceContainerKind === 'children') {
      return {
        ...parentNode,
        children: sourceList,
      };
    }
    if (sourceContainerKind === 'slots') {
      return {
        ...parentNode,
        slots: {
          ...parentNode.slots,
          [sourceSlotName]: sourceList,
        },
      };
    }
    return {
      ...parentNode,
      templateRef: {
        ...parentTplRef,
        slots: {
          ...parentTplRef?.slots,
          [sourceSlotName]: sourceList,
        },
      },
    } as JsonUiNode;
  });

  const skippedFlowRoutes: SkippedCopiedFlowRoute[] = [];
  if (actionRemap.size > 0) {
    const flows = listScreenFlowsInBundle(bundle);
    for (const [oldAction, mappedList] of actionRemap.entries()) {
      const effective = resolveScreenFlowTransitionForSource(flows, sourceScreenId, oldAction);
      if (effective) {
        for (const mappedNew of mappedList) {
          skippedFlowRoutes.push({
            sourceScreenId,
            oldAction,
            newAction: mappedNew,
            targetScreenId: effective.to,
          });
        }
      }
    }
  }

  let dedupedActionsCount = 0;
  for (const mappedList of actionRemap.values()) dedupedActionsCount += mappedList.length;

  return {
    bundle: nextBundle,
    newPath: createdPath,
    dedupedActionsCount,
    skippedFlowRoutes,
  };
}

export function pasteNodesIntoBundle(
  bundle: JsonUiPackageBundle,
  clipboardNodes: JsonUiNode[],
  targetContainerPath: string,
  offsetPx = 16,
  density = 1,
): { bundle: JsonUiPackageBundle; pastedPaths: string[] } {
  if (clipboardNodes.length === 0) return { bundle, pastedPaths: [] };
  const targetContainer = findNodeInBundle(bundle, targetContainerPath);
  if (!targetContainer || !canNodeAcceptChildren(targetContainer.type)) {
    return { bundle, pastedPaths: [] };
  }

  const targetLayoutType = targetContainer.layout?.type ?? 'none';
  const templatesById = new Map(listTemplatesInBundle(bundle).map((t) => [t.id, t.asset]));
  const usedActions = collectUsedActionsInBundle(bundle);
  const pastedPaths: string[] = [];

  const nextBundle = updateNodeInBundle(bundle, targetContainerPath, (container) => {
    const children = Array.isArray(container.children) ? [...container.children] : [];
    const existingIds = new Set(children.map((c) => c.id).filter(Boolean));

    for (const rawItem of clipboardNodes) {
      let cloned = dedupeClonedSubtreeActions(rawItem, usedActions);
      const baseId = (cloned.id || cloned.type || 'item').replace(/[^a-zA-Z0-9_]/g, '_');
      let nextId = existingIds.has(baseId) ? `${baseId}_copy` : baseId;
      let suffix = 2;
      while (existingIds.has(nextId)) {
        nextId = `${baseId}_copy_${suffix++}`;
      }
      existingIds.add(nextId);
      cloned.id = nextId;

      const pl = readEffectivePlacementForMove(cloned, templatesById) ?? {};
      if (targetLayoutType === 'flex' || targetLayoutType === 'grid') {
        cloned = writeNodePlacementRespectingTemplateRef(cloned, {
          ...pl,
          mode: 'flow',
        });
      } else {
        const curX = parseScalarPx(pl.x, density) ?? 16;
        const curY = parseScalarPx(pl.y, density) ?? 16;
        cloned = writeNodePlacementRespectingTemplateRef(cloned, {
          ...pl,
          mode: 'absolute',
          x: formatScalarPreservingUnit(curX + offsetPx, pl.x, density),
          y: formatScalarPreservingUnit(curY + offsetPx, pl.y, density),
        });
      }

      children.push(cloned);
      pastedPaths.push(`${targetContainerPath}/${nextId}`);
    }

    return { ...container, children };
  });

  return { bundle: nextBundle, pastedPaths };
}

export function renameNodeInBundle(
  bundle: JsonUiPackageBundle,
  targetPath: string,
  requestedNewId: string,
): { bundle: JsonUiPackageBundle; newPath: string | null; error?: string } {
  const trimmed = requestedNewId.trim();
  if (!trimmed) {
    return { bundle, newPath: null, error: localize('节点 ID 不能为空', 'Node ID cannot be empty') };
  }
  if (trimmed.includes('/') || trimmed.includes('.')) {
    return {
      bundle,
      newPath: null,
      error: localize(
        '节点 ID 不能包含 "." 或 "/"（relativeTo 使用点路径）',
        'Node ID cannot contain "." or "/" (relativeTo uses dot paths)',
      ),
    };
  }

  const segments = targetPath.split('/').filter(Boolean);
  if (segments.length < 2) {
    return {
      bundle,
      newPath: null,
      error: localize(
        '不支持在此直接重命名顶层屏幕节点',
        'Top-level screen nodes cannot be renamed directly here',
      ),
    };
  }

  const oldId = segments[segments.length - 1];
  if (oldId === trimmed) {
    return { bundle, newPath: targetPath };
  }

  const parentPath = `/${segments.slice(0, -1).join('/')}`;
  const parentNode = findNodeInBundle(bundle, parentPath);
  if (!parentNode) {
    return {
      bundle,
      newPath: null,
      error: localize('未找到父容器节点', 'Parent container node not found'),
    };
  }

  const siblingNodes = collectDirectChildAndSlotNodes(parentNode);
  if (siblingNodes.some((c) => c.id === trimmed)) {
    return {
      bundle,
      newPath: null,
      error: localize(`同级已存在 ID "${trimmed}"`, `Sibling ID "${trimmed}" already exists`),
    };
  }

  const newAbsPath = `${parentPath}/${trimmed}`;
  const next = updateNodeInBundle(bundle, targetPath, (node) => ({
    ...node,
    id: trimmed,
  }));
  return {
    bundle: remapScreenNodeReferences(next, targetPath, newAbsPath),
    newPath: newAbsPath,
  };
}

/** When a text input is removed, omit newPath to clear keyboard targets to it. */
export function remapScreenNodeReferences(
  bundle: JsonUiPackageBundle,
  oldPath: string,
  newPath?: string,
  { clearKeyboardTarget = false } = {},
): JsonUiPackageBundle {
  if (newPath === oldPath && !clearKeyboardTarget) return bundle;
  const [, screenId, ...oldSegments] = oldPath.split('/');
  const newSegments = newPath?.split('/').slice(2);
  const oldDotPath = oldSegments.join('.');
  const newDotPath = newSegments?.join('.');
  const remapPrefix = (value: string, from: string, to: string | undefined, separator: string) => {
    if (value !== from && !value.startsWith(`${from}${separator}`)) return value;
    return to === undefined ? undefined : `${to}${value.slice(from.length)}`;
  };
  const remapViewRef = (ref: string, to: string | undefined) => {
    const relative = /^\$\{view\.([^}]+)\}$/.exec(ref)?.[1];
    if (relative === undefined) return ref;
    const remapped = remapPrefix(relative, oldDotPath, to, '.');
    return remapped === undefined ? undefined : `\${view.${remapped}}`;
  };
  const patchKeyboardProps = (
    props: JsonUiNode['keyboardProps'],
    inOverride = false,
  ): JsonUiNode['keyboardProps'] => {
    const ref = props?.targetTextInput;
    if (typeof ref !== 'string' || !ref) return props;
    // Plain targets in overrides can refer to a different input local to that instance.
    if (inOverride && !ref.startsWith('/') && !ref.startsWith('${view.')) return props;
    const keyboardPath = clearKeyboardTarget ? undefined : newPath;
    const keyboardSegments = clearKeyboardTarget ? undefined : newSegments;
    const targetTextInput = ref.startsWith('/')
      ? remapPrefix(ref, oldPath, keyboardPath, '/')
      : ref.startsWith('${view.')
        ? remapViewRef(ref, keyboardSegments?.join('.'))
        : ref.includes('/')
          ? remapPrefix(ref, oldSegments.join('/'), keyboardSegments?.join('/'), '/')
          : remapPrefix(ref, oldDotPath, keyboardSegments?.join('.'), '.');
    if (targetTextInput === ref) return props;
    const next = { ...props, targetTextInput };
    if (targetTextInput === undefined) {
      if (inOverride) next.targetTextInput = '';
      else delete next.targetTextInput;
    }
    return next;
  };
  const patchEvents = (events: JsonUiNode['events']): JsonUiNode['events'] => {
    if (!newPath || !Array.isArray(events)) return events;
    const patchTarget = <T extends { target?: string }>(effect: T): T => {
      const target = effect?.target;
      if (typeof target !== 'string' || !target.startsWith('/')) return effect;
      const remapped = remapPrefix(target, oldPath, newPath, '/');
      return remapped === target ? effect : { ...effect, target: remapped };
    };
    const mapped = events.map((event) => {
      if (!Array.isArray(event?.effects)) return event;
      const effects = event.effects.map((effect) => {
        const patched = patchTarget(effect);
        if (!Array.isArray(effect?.updates)) return patched;
        const updates = effect.updates.map(patchTarget);
        return updates.some((update, i) => update !== effect.updates![i])
          ? { ...patched, updates }
          : patched;
      });
      return effects.some((effect, i) => effect !== event.effects![i])
        ? { ...event, effects }
        : event;
    });
    return mapped.some((event, i) => event !== events[i]) ? mapped : events;
  };
  const patchPlacement = (placement: JsonUiNode['placement']): JsonUiNode['placement'] => {
    const ref = placement?.relativeTo;
    if (!newPath || typeof ref !== 'string') return placement;
    const relativeTo = ref.startsWith('/')
      ? remapPrefix(ref, oldPath, newPath, '/')
      : ref.startsWith('${view.')
        ? remapViewRef(ref, newDotPath)
        : remapPrefix(ref, oldDotPath, newDotPath, '.');
    return relativeTo === ref ? placement : { ...placement, relativeTo };
  };
  const owner = listScreensInBundle(bundle).find(({ screen }) => screen.id === screenId);
  if (!owner) return bundle;
  // The screen wrapper and its node can both carry references. Work on a private
  // copy so edits to legacy maps do not affect the master or undo history.
  const screen = structuredClone(owner.screen);
  function patchProperties(props: Partial<JsonUiNode>, inOverride = false) {
    if (props.placement) props.placement = patchPlacement(props.placement);
    if (props.keyboardProps) props.keyboardProps = patchKeyboardProps(props.keyboardProps, inOverride);
    if (props.events) props.events = patchEvents(props.events);
  }
  function patchReferences(node: JsonUiNode) {
    if (!isPropertyMap(node)) return;
    for (const layer of [node, node.templateRef]) {
      if (!isPropertyMap(layer)) continue;
      patchProperties(layer);
      if (!isPropertyMap(layer.overrides)) continue;
      for (const override of Object.values(layer.overrides)) {
        if (isPropertyMap(override)) patchProperties(override, true);
      }
    }
    collectDirectChildAndSlotNodes(node).forEach(patchReferences);
  }
  patchReferences(screen as JsonUiNode);
  if (screen.node) patchReferences(screen.node);
  return withBinaryAssets({ ...bundle.files, [owner.filePath]: screen }, bundle);
}

export function reorderLayerZIndex(
  bundle: JsonUiPackageBundle,
  targetPath: string,
  direction: 'front' | 'back' | 'forward' | 'backward',
): JsonUiPackageBundle {
  const segments = targetPath.split('/').filter(Boolean);
  if (segments.length < 2) return bundle;
  const childId = segments[segments.length - 1];
  const parentPath = `/${segments.slice(0, -1).join('/')}`;

  return updateNodeInBundle(bundle, parentPath, (parent) => {
    const children = Array.isArray(parent.children) ? [...parent.children] : [];
    const idx = children.findIndex((c) => c.id === childId);
    if (idx < 0 || children.length <= 1) return parent;

    let toIdx = idx;
    if (direction === 'front') toIdx = children.length - 1;
    else if (direction === 'back') toIdx = 0;
    else if (direction === 'forward') toIdx = Math.min(children.length - 1, idx + 1);
    else if (direction === 'backward') toIdx = Math.max(0, idx - 1);

    if (toIdx === idx) return parent;
    const [item] = children.splice(idx, 1);
    children.splice(toIdx, 0, item);
    return { ...parent, children };
  });
}

export type LayerDropPosition = 'before' | 'after' | 'inside';

/**
 * Move or reparent a node inside the same screen's layer tree, automatically translating
 * screen-space coordinates into the new parent's content box (for free layout) or switching
 * to `mode: 'flow'` (for Flex/Grid containers).
 */
export function moveNodeInTree(
  bundle: JsonUiPackageBundle,
  sourcePath: string,
  targetPath: string,
  position: LayerDropPosition,
  frameByPath: Map<string, WasmResolvedFrame>,
  density = 1,
  constants?: Record<string, unknown>,
): { bundle: JsonUiPackageBundle; newPath: string | null } {
  if (sourcePath === targetPath) return { bundle, newPath: null };
  // Prevent dropping an ancestor into itself or its own descendant
  if (targetPath.startsWith(`${sourcePath}/`)) {
    return { bundle, newPath: null };
  }

  const srcSegs = sourcePath.split('/').filter(Boolean);
  const tgtSegs = targetPath.split('/').filter(Boolean);
  if (srcSegs.length < 2 || tgtSegs.length < 1 || srcSegs[0] !== tgtSegs[0]) {
    return { bundle, newPath: null };
  }

  const srcId = srcSegs[srcSegs.length - 1];
  const srcParentPath = `/${srcSegs.slice(0, -1).join('/')}`;
  const targetNode = findNodeInBundle(bundle, targetPath);
  if (!targetNode) return { bundle, newPath: null };

  let destParentPath: string;
  if (position === 'inside') {
    if (!canNodeAcceptChildren(targetNode.type)) {
      return { bundle, newPath: null };
    }
    destParentPath = targetPath;
  } else {
    if (tgtSegs.length < 2) {
      return { bundle, newPath: null }; // cannot drop before/after root screen
    }
    destParentPath = `/${tgtSegs.slice(0, -1).join('/')}`;
  }

  const movingNodeOrig = findNodeInBundle(bundle, sourcePath);
  const destParentOrig = findNodeInBundle(bundle, destParentPath);
  if (!movingNodeOrig || !destParentOrig) {
    return { bundle, newPath: null };
  }

  // Same-parent sibling reorder
  if (srcParentPath === destParentPath && position !== 'inside') {
    const siblings = destParentOrig.children ?? [];
    const tgtId = tgtSegs[tgtSegs.length - 1];
    const tgtIdx = siblings.findIndex((c) => c.id === tgtId);
    if (tgtIdx < 0) return { bundle, newPath: null };
    const insertIndex = position === 'before' ? tgtIdx : tgtIdx + 1;
    return {
      bundle: reorderChildInBundle(bundle, destParentPath, srcId, insertIndex),
      newPath: sourcePath,
    };
  }

  // Reparenting (or moving to end of same container via 'inside')
  const templatesById = new Map(listTemplatesInBundle(bundle).map((t) => [t.id, t.asset]));
  let movedClone = structuredClone(movingNodeOrig);

  // Remove from source parent first
  let working = deleteNodesFromBundle(bundle, [sourcePath]);
  const freshDestParent = findNodeInBundle(working, destParentPath);
  if (!freshDestParent) return { bundle, newPath: null };

  // Ensure unique ID inside destination parent
  const existingIds = new Set((freshDestParent.children ?? []).map((c) => c.id).filter(Boolean));
  let finalId = srcId;
  let suffix = 2;
  while (existingIds.has(finalId)) {
    finalId = `${srcId}_${suffix++}`;
  }
  movedClone.id = finalId;

  // Adapt placement for destination layout
  if (srcParentPath !== destParentPath) {
    const resolvedDestLayoutObj =
      typeof freshDestParent.layout === 'string'
        ? resolveStudioConstant(
            freshDestParent.layout,
            constants ?? getStudioConstants(bundle, { width: 480, height: 480, density }),
          )
        : freshDestParent.layout;
    const destLayout =
      resolvedDestLayoutObj &&
      typeof resolvedDestLayoutObj === 'object' &&
      !Array.isArray(resolvedDestLayoutObj) &&
      typeof (resolvedDestLayoutObj as { type?: unknown }).type === 'string'
        ? (resolvedDestLayoutObj as { type: string }).type
        : 'none';
    const prevPl = readEffectivePlacementForMove(movedClone, templatesById) ?? {};
    if (destLayout === 'flex' || destLayout === 'grid') {
      movedClone = writeNodePlacementRespectingTemplateRef(movedClone, {
        ...prevPl,
        mode: 'flow',
      });
    } else {
      const srcFrame = frameByPath.get(sourcePath);
      const destFrame = frameByPath.get(destParentPath);
      const localX =
        srcFrame && destFrame
          ? Math.max(0, srcFrame.x - destFrame.contentX)
          : (parseScalarPx(prevPl.x, density) ?? 16);
      const localY =
        srcFrame && destFrame
          ? Math.max(0, srcFrame.y - destFrame.contentY)
          : (parseScalarPx(prevPl.y, density) ?? 16);
      movedClone = writeNodePlacementRespectingTemplateRef(movedClone, {
        ...prevPl,
        mode: 'absolute',
        x: formatScalarPreservingUnit(localX, prevPl.x, density, true),
        y: formatScalarPreservingUnit(localY, prevPl.y, density, true),
      });
    }
  }

  working = updateNodeInBundle(working, destParentPath, (destParent) => {
    const children = Array.isArray(destParent.children) ? [...destParent.children] : [];
    if (position === 'inside') {
      children.push(movedClone);
    } else {
      const tgtId = tgtSegs[tgtSegs.length - 1];
      const tgtIdx = children.findIndex((c) => c.id === tgtId);
      const insertAt = tgtIdx < 0 ? children.length : position === 'before' ? tgtIdx : tgtIdx + 1;
      children.splice(insertAt, 0, movedClone);
    }
    return { ...destParent, children };
  });

  const newPath = `${destParentPath}/${finalId}`;
  return { bundle: remapScreenNodeReferences(working, sourcePath, newPath), newPath };
}

/**
 * Group one or more sibling nodes into a new wrapper `container` (`Ctrl+G`),
 * preserving exact visual pixel positions in Free layout and flow order in Flex layout.
 */
export function groupNodesIntoContainer(
  bundle: JsonUiPackageBundle,
  selectedPaths: string[],
  frameByPath: Map<string, WasmResolvedFrame>,
  density = 1,
): {
  bundle: JsonUiPackageBundle;
  groupPath: string | null;
  remappedPaths: Array<{ oldPath: string; newPath: string }>;
} {
  const validPaths = selectedPaths.filter((p) => p.split('/').filter(Boolean).length >= 2);
  if (validPaths.length === 0) return { bundle, groupPath: null, remappedPaths: [] };

  const firstSegs = validPaths[0].split('/').filter(Boolean);
  const parentPath = `/${firstSegs.slice(0, -1).join('/')}`;
  // Require all grouped items to share the same parent
  const sameParentPaths = validPaths.filter(
    (p) => `/${p.split('/').filter(Boolean).slice(0, -1).join('/')}` === parentPath,
  );
  if (sameParentPaths.length === 0) return { bundle, groupPath: null, remappedPaths: [] };

  const parentNode = findNodeInBundle(bundle, parentPath);
  if (!parentNode || !Array.isArray(parentNode.children)) {
    return { bundle, groupPath: null, remappedPaths: [] };
  }

  const selectedIdSet = new Set(
    sameParentPaths.map((p) => {
      const s = p.split('/').filter(Boolean);
      return s[s.length - 1];
    }),
  );

  const parentLayoutType = parentNode.layout?.type ?? 'none';
  const parentFrame = frameByPath.get(parentPath);
  const templatesById = new Map(listTemplatesInBundle(bundle).map((t) => [t.id, t.asset]));

  let createdGroupPath: string | null = null;
  let groupedChildIds: string[] = [];
  const nextBundle = updateNodeInBundle(bundle, parentPath, (parent) => {
    const children = Array.isArray(parent.children) ? [...parent.children] : [];
    const firstIdx = children.findIndex((c) => c.id && selectedIdSet.has(c.id));
    if (firstIdx < 0) return parent;

    const groupedChildren = children.filter((c) => c.id && selectedIdSet.has(c.id));
    groupedChildIds = groupedChildren.map((c) => c.id).filter((id): id is string => Boolean(id));
    const remainingChildren = children.filter((c) => !c.id || !selectedIdSet.has(c.id));

    const groupId = generateUniqueChildId({ ...parent, children: remainingChildren }, 'group');

    let groupNode: JsonUiNode;
    if (parentLayoutType === 'none') {
      // Compute combined bounding box in canvas coordinates
      const memberFrames = groupedChildren
        .map((ch) => frameByPath.get(`${parentPath}/${ch.id ?? ''}`))
        .filter((f): f is WasmResolvedFrame => Boolean(f));

      const minX = memberFrames.length > 0 ? Math.min(...memberFrames.map((f) => f.x)) : 24;
      const minY = memberFrames.length > 0 ? Math.min(...memberFrames.map((f) => f.y)) : 24;
      const maxX =
        memberFrames.length > 0 ? Math.max(...memberFrames.map((f) => f.x + f.width)) : 204;
      const maxY =
        memberFrames.length > 0 ? Math.max(...memberFrames.map((f) => f.y + f.height)) : 144;

      const groupLocalX = minX - (parentFrame?.contentX ?? 0);
      const groupLocalY = minY - (parentFrame?.contentY ?? 0);
      const groupW = Math.max(16, maxX - minX);
      const groupH = Math.max(16, maxY - minY);

      const translatedChildren = groupedChildren.map((ch) => {
        const cf = frameByPath.get(`${parentPath}/${ch.id ?? ''}`);
        const prevPl = readEffectivePlacementForMove(ch, templatesById) ?? {};
        const relX = cf ? cf.x - minX : 0;
        const relY = cf ? cf.y - minY : 0;
        return writeNodePlacementRespectingTemplateRef(structuredClone(ch), {
          ...prevPl,
          mode: 'absolute',
          x: formatScalarPreservingUnit(relX, prevPl.x, density, true),
          y: formatScalarPreservingUnit(relY, prevPl.y, density, true),
        });
      });

      groupNode = {
        type: 'container',
        id: groupId,
        layout: { type: 'none' },
        placement: {
          mode: 'absolute',
          x: `${Math.round(groupLocalX / (density > 0 ? density : 1))}dp`,
          y: `${Math.round(groupLocalY / (density > 0 ? density : 1))}dp`,
          width: `${Math.round(groupW / (density > 0 ? density : 1))}dp`,
          height: `${Math.round(groupH / (density > 0 ? density : 1))}dp`,
        },
        children: translatedChildren,
      };
    } else {
      const flow = parent.layout?.flexFlow ?? 'row';
      groupNode = {
        type: 'container',
        id: groupId,
        layout: {
          type: 'flex',
          flexFlow: flow,
          gap: parent.layout?.gap ?? '8dp',
          crossAlign: 'center',
        },
        placement: {
          mode: 'flow',
          width: 'wrap',
          height: 'wrap',
        },
        children: groupedChildren.map((ch) => structuredClone(ch)),
      };
    }

    const insertPos = Math.min(firstIdx, remainingChildren.length);
    remainingChildren.splice(insertPos, 0, groupNode);
    createdGroupPath = `${parentPath}/${groupId}`;
    return { ...parent, children: remainingChildren };
  });

  const remappedPaths: Array<{ oldPath: string; newPath: string }> = [];
  let finalBundle = nextBundle;
  if (createdGroupPath) {
    for (const childId of groupedChildIds) {
      const oldPath = `${parentPath}/${childId}`;
      const newPath = `${createdGroupPath}/${childId}`;
      remappedPaths.push({ oldPath, newPath });
      finalBundle = remapScreenNodeReferences(finalBundle, oldPath, newPath);
    }
  }

  return { bundle: finalBundle, groupPath: createdGroupPath, remappedPaths };
}

/**
 * Ungroup a `container` node (`Ctrl+Shift+G`), releasing its direct children into its parent
 * while preserving exact screen coordinates in Free layout.
 */
export function ungroupContainerNode(
  bundle: JsonUiPackageBundle,
  containerPath: string,
  frameByPath: Map<string, WasmResolvedFrame>,
  density = 1,
): {
  bundle: JsonUiPackageBundle;
  releasedPaths: string[];
  remappedPaths: Array<{ oldPath: string; newPath: string }>;
} {
  const segs = containerPath.split('/').filter(Boolean);
  if (segs.length < 2) return { bundle, releasedPaths: [], remappedPaths: [] };

  const containerId = segs[segs.length - 1];
  const parentPath = `/${segs.slice(0, -1).join('/')}`;
  const containerNode = findNodeInBundle(bundle, containerPath);
  const parentNode = findNodeInBundle(bundle, parentPath);

  if (
    !containerNode ||
    containerNode.type !== 'container' ||
    !Array.isArray(containerNode.children) ||
    containerNode.children.length === 0 ||
    !parentNode
  ) {
    return { bundle, releasedPaths: [], remappedPaths: [] };
  }

  const parentLayout = parentNode.layout?.type ?? 'none';
  const parentFrame = frameByPath.get(parentPath);
  const containerFrame = frameByPath.get(containerPath);
  const templatesById = new Map(listTemplatesInBundle(bundle).map((t) => [t.id, t.asset]));
  const releasedPaths: string[] = [];
  const remappedPaths: Array<{ oldPath: string; newPath: string }> = [];

  const nextBundle = updateNodeInBundle(bundle, parentPath, (parent) => {
    const siblings = Array.isArray(parent.children) ? [...parent.children] : [];
    const idx = siblings.findIndex((c) => c.id === containerId);
    if (idx < 0) return parent;

    const existingIds = new Set(
      siblings
        .filter((_, i) => i !== idx)
        .map((c) => c.id)
        .filter(Boolean),
    );

    const releasedNodes = (containerNode.children ?? []).map((child) => {
      let cloned = structuredClone(child);
      const origId = cloned.id || 'item';
      let nextId = origId;
      let suffix = 2;
      while (existingIds.has(nextId)) {
        nextId = `${origId}_${suffix++}`;
      }
      existingIds.add(nextId);
      cloned.id = nextId;

      const childFrame = frameByPath.get(`${containerPath}/${origId}`);
      const prevPl = readEffectivePlacementForMove(cloned, templatesById) ?? {};

      if (parentLayout === 'flex' || parentLayout === 'grid') {
        cloned = writeNodePlacementRespectingTemplateRef(
          cloned,
          stripRelativePlacementForMode(
            cloned,
            {
              ...prevPl,
              mode: 'flow',
            },
            templatesById,
          ),
        );
      } else {
        const fallbackX = (containerFrame?.localX ?? 0) + (parseScalarPx(prevPl.x, density) ?? 0);
        const fallbackY = (containerFrame?.localY ?? 0) + (parseScalarPx(prevPl.y, density) ?? 0);
        const newLocalX =
          childFrame && parentFrame ? childFrame.x - parentFrame.contentX : fallbackX;
        const newLocalY =
          childFrame && parentFrame ? childFrame.y - parentFrame.contentY : fallbackY;
        cloned = writeNodePlacementRespectingTemplateRef(
          cloned,
          stripRelativePlacementForMode(
            cloned,
            {
              ...prevPl,
              mode: 'absolute',
              x: formatScalarPreservingUnit(newLocalX, prevPl.x, density, true),
              y: formatScalarPreservingUnit(newLocalY, prevPl.y, density, true),
            },
            templatesById,
          ),
        );
      }

      const newNodePath = `${parentPath}/${nextId}`;
      releasedPaths.push(newNodePath);
      if (child.id) {
        remappedPaths.push({ oldPath: `${containerPath}/${origId}`, newPath: newNodePath });
      }
      return cloned;
    });

    siblings.splice(idx, 1, ...releasedNodes);
    return { ...parent, children: siblings };
  });

  let finalBundle = nextBundle;
  for (const { oldPath, newPath } of remappedPaths) {
    finalBundle = remapScreenNodeReferences(finalBundle, oldPath, newPath);
  }

  return { bundle: finalBundle, releasedPaths, remappedPaths };
}

export function deleteNodesFromBundle(
  bundle: JsonUiPackageBundle,
  targetPaths: string[],
): JsonUiPackageBundle {
  const deleteSet = new Set(targetPaths.filter((p) => p.split('/').filter(Boolean).length >= 2));
  if (deleteSet.size === 0) return bundle;

  const affectedScreens = new Set(
    Array.from(deleteSet).map((p) => p.split('/').filter(Boolean)[0]),
  );

  const nextFiles: Record<string, unknown> = { ...bundle.files };
  for (const [filePath, raw] of Object.entries(bundle.files)) {
    if (!raw || typeof raw !== 'object' || (raw as { type?: string }).type !== 'viewScreen') {
      continue;
    }
    const screenId = (raw as { id?: string }).id;
    if (!screenId || !affectedScreens.has(screenId)) continue;

    const screenClone = structuredClone(raw) as JsonUiScreenAsset;
    const filterChildren = (
      children: JsonUiNode[] | undefined,
      parentPath: string,
    ): JsonUiNode[] | undefined => {
      if (!Array.isArray(children)) return children;
      return children
        .filter((child) => !deleteSet.has(`${parentPath}/${child.id ?? ''}`))
        .map((child) => {
          const currentPath = `${parentPath}/${child.id ?? ''}`;
          let nextChild = child;
          if (child.children) {
            nextChild = { ...nextChild, children: filterChildren(child.children, currentPath) };
          }
          if (child.slots && typeof child.slots === 'object') {
            const nextSlots: Record<string, JsonUiNode[]> = {};
            for (const [slotName, slotChildren] of Object.entries(child.slots)) {
              nextSlots[slotName] = filterChildren(slotChildren, currentPath) ?? [];
            }
            nextChild = { ...nextChild, slots: nextSlots };
          }
          const tplRef = child.templateRef as
            | { slots?: Record<string, JsonUiNode[]>; [k: string]: unknown }
            | undefined;
          if (tplRef?.slots && typeof tplRef.slots === 'object') {
            const nextTplSlots: Record<string, JsonUiNode[]> = {};
            for (const [slotName, slotChildren] of Object.entries(tplRef.slots)) {
              nextTplSlots[slotName] = filterChildren(slotChildren, currentPath) ?? [];
            }
            nextChild = {
              ...nextChild,
              templateRef: { ...tplRef, slots: nextTplSlots },
            } as JsonUiNode;
          }
          return nextChild;
        });
    };

    if (screenClone.node) {
      screenClone.node.children = filterChildren(screenClone.node.children, `/${screenId}`);
      if (screenClone.node.slots && typeof screenClone.node.slots === 'object') {
        const nextRootSlots: Record<string, JsonUiNode[]> = {};
        for (const [slotName, slotChildren] of Object.entries(screenClone.node.slots)) {
          nextRootSlots[slotName] = filterChildren(slotChildren, `/${screenId}`) ?? [];
        }
        screenClone.node.slots = nextRootSlots;
      }
      const rootTplRef = screenClone.node.templateRef as
        | { slots?: Record<string, JsonUiNode[]>; [k: string]: unknown }
        | undefined;
      if (rootTplRef?.slots && typeof rootTplRef.slots === 'object') {
        const nextRootTplSlots: Record<string, JsonUiNode[]> = {};
        for (const [slotName, slotChildren] of Object.entries(rootTplRef.slots)) {
          nextRootTplSlots[slotName] = filterChildren(slotChildren, `/${screenId}`) ?? [];
        }
        screenClone.node = {
          ...screenClone.node,
          templateRef: { ...rootTplRef, slots: nextRootTplSlots },
        } as JsonUiNode;
      }
    } else {
      screenClone.children = filterChildren(screenClone.children, `/${screenId}`);
    }
    nextFiles[filePath] = screenClone;
  }

  return withBinaryAssets(nextFiles, bundle);
}

// --- Asset & Root Helpers ---

function ensureRootAssetRegistered(
  files: Record<string, unknown>,
  assetPath: string,
  insertBeforeScreens = false,
  variantIndex?: number,
): void {
  const rawRoot = files['root.json'];
  if (!rawRoot || typeof rawRoot !== 'object') return;
  type AssetList = { assets?: unknown[] };
  const rootObj = structuredClone(rawRoot) as AssetList & { variants?: AssetList[] };
  const scope = variantIndex === undefined ? rootObj : rootObj.variants?.[variantIndex];
  if (!scope) throw new Error(`Missing manifest variant at index ${variantIndex}.`);
  const assets = Array.isArray(scope.assets) ? scope.assets : [];
  if (assets.includes(assetPath)) {
    return;
  }
  if (insertBeforeScreens) {
    const firstScreenIdx = assets.findIndex((entry) => {
      const asset = typeof entry === 'string' ? files[entry.replace(/^\.\//, '')] : entry;
      const type = (asset as { type?: string } | undefined)?.type;
      return type === 'viewScreen' || type === 'screenFlow';
    });
    if (firstScreenIdx >= 0) {
      assets.splice(firstScreenIdx, 0, assetPath);
    } else {
      assets.push(assetPath);
    }
  } else {
    assets.push(assetPath);
  }
  scope.assets = assets;
  files['root.json'] = rootObj;
}

export function listImageAssetsInBundle(bundle: JsonUiPackageBundle): JsonUiImageEntry[] {
  const list: JsonUiImageEntry[] = [];
  const seenIds = new Set<string>();
  for (const { imgSet } of collectEditableImageSets(bundle.files)) {
    for (const img of imgSet.images) {
      if (img && typeof img.id === 'string' && !seenIds.has(img.id)) {
        seenIds.add(img.id);
        list.push(img);
      }
    }
  }
  return list;
}

export function ensurePlaceholderImageInBundle(bundle: JsonUiPackageBundle): JsonUiPackageBundle {
  const existing = listImageAssetsInBundle(bundle);
  if (existing.some((img) => img.id === 'studio_placeholder')) {
    return bundle;
  }
  return registerImageAssetInBundle(bundle, {
    id: 'studio_placeholder',
    fileName: 'studio_placeholder.png',
    bytes: getBuiltInPlaceholderPng(),
    width: 64,
    height: 64,
  });
}

function getImageSetDir(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(0, idx + 1) : '';
}

function resolveImageBinaryKey(imageSetDir: string, src: string): string {
  const clean = String(src || '').replace(/^\.\//, '');
  if (!clean) return '';
  if (clean.startsWith('/') || !imageSetDir) return clean.replace(/^\/+/, '');
  return `${imageSetDir}${clean}`;
}

export function allocateUniqueImageId(bundle: JsonUiPackageBundle, rawId: string): string {
  const baseId = rawId.replace(/[^a-zA-Z0-9_]/g, '_') || `img_${Date.now()}`;
  const usedIds = new Set<string>();
  for (const asset of listAuthoredBundleAssets(bundle)) {
    if (
      asset &&
      typeof asset === 'object' &&
      (asset as { type?: string }).type === 'imageSet' &&
      Array.isArray((asset as JsonUiImageSetAsset).images)
    ) {
      for (const img of (asset as JsonUiImageSetAsset).images) {
        if (img && typeof img.id === 'string') usedIds.add(img.id);
      }
    }
  }
  if (!usedIds.has(baseId)) return baseId;
  let suffix = 2;
  while (usedIds.has(`${baseId}_${suffix}`)) {
    suffix++;
  }
  return `${baseId}_${suffix}`;
}

export function registerImageAssetInBundle(
  bundle: JsonUiPackageBundle,
  params: {
    id: string;
    fileName: string;
    bytes: Uint8Array;
    width: number;
    height: number;
  },
): JsonUiPackageBundle {
  const nextFiles = structuredClone(bundle.files);
  const nextBinary = { ...bundle.binaryAssets };
  const cleanId = allocateUniqueImageId(bundle, params.id);
  const cleanFileName = params.fileName.replace(/[^a-zA-Z0-9._-]/g, '_') || `${cleanId}.png`;

  const indexKey = 'images/index.json';
  const targetDir = getImageSetDir(indexKey);
  const existingBinaryKeys = new Set<string>(
    Object.keys(nextBinary).map((k) => k.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()),
  );
  for (const [fp, asset] of Object.entries(bundle.files)) {
    if (
      asset &&
      typeof asset === 'object' &&
      (asset as { type?: string }).type === 'imageSet' &&
      Array.isArray((asset as JsonUiImageSetAsset).images)
    ) {
      const dir = getImageSetDir(fp);
      for (const img of (asset as JsonUiImageSetAsset).images) {
        const key = resolveImageBinaryKey(dir, img.src);
        if (key) existingBinaryKeys.add(key.toLowerCase());
      }
    }
  }

  let finalFileName = cleanFileName;
  if (existingBinaryKeys.has(resolveImageBinaryKey(targetDir, finalFileName).toLowerCase())) {
    const dotIdx = cleanFileName.lastIndexOf('.');
    const stem = dotIdx > 0 ? cleanFileName.slice(0, dotIdx) : cleanFileName;
    const ext = dotIdx > 0 ? cleanFileName.slice(dotIdx) : '';
    let suffix = 2;
    let candidate = `${stem}_${suffix}${ext}`;
    while (existingBinaryKeys.has(resolveImageBinaryKey(targetDir, candidate).toLowerCase())) {
      suffix++;
      candidate = `${stem}_${suffix}${ext}`;
    }
    finalFileName = candidate;
  }

  const binPath = resolveImageBinaryKey(targetDir, finalFileName);
  nextBinary[binPath] = params.bytes;

  const existingIndex = nextFiles[indexKey] as JsonUiImageSetAsset | undefined;
  const currentImages = Array.isArray(existingIndex?.images) ? [...existingIndex.images] : [];
  currentImages.push({
    id: cleanId,
    src: finalFileName,
    width: params.width,
    height: params.height,
    preload: true,
  });

  nextFiles[indexKey] = {
    type: 'imageSet',
    images: currentImages,
  } satisfies JsonUiImageSetAsset;

  ensureRootAssetRegistered(nextFiles, indexKey, true);
  return {
    files: nextFiles,
    binaryAssets: nextBinary,
  };
}

export function listTokensFromConstants(constants: unknown): StudioConstantToken[] {
  const tokens: StudioConstantToken[] = [];
  const walk = (obj: unknown, prefix: string[]) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const next = [...prefix, k];
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
        walk(v, next);
      } else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        const keyPath = next.join('.');
        const isColor = typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim());
        tokens.push({
          ref: `\${constant.${keyPath}}`,
          keyPath,
          value: v,
          isColor,
        });
      }
    }
  };

  walk(constants, []);
  return tokens;
}

export function listConstantsTokens(bundle: JsonUiPackageBundle): StudioConstantToken[] {
  return Object.values(bundle.files).flatMap((raw) =>
    isPropertyMap(raw) && raw.type === 'constant' ? listTokensFromConstants(raw.data) : [],
  );
}

export function listStyleRefsInBundle(bundle: JsonUiPackageBundle): string[] {
  const keys = new Set<string>();
  for (const raw of Object.values(bundle.files)) {
    if (
      raw &&
      typeof raw === 'object' &&
      (raw as { type?: string }).type === 'styleSet' &&
      (raw as { styles?: Record<string, unknown> }).styles
    ) {
      for (const k of Object.keys((raw as { styles: Record<string, unknown> }).styles)) {
        keys.add(k);
      }
    }
  }
  return Array.from(keys);
}

// --- Node & Screen Creation ---

export function generateUniqueChildId(parentNode: JsonUiNode, prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_]/g, '_') || 'node';
  const existing = new Set(
    (Array.isArray(parentNode.children) ? parentNode.children : [])
      .map((c) => c.id)
      .filter((x): x is string => Boolean(x)),
  );
  let idx = 1;
  while (existing.has(`${cleanPrefix}_${idx}`)) {
    idx++;
  }
  return `${cleanPrefix}_${idx}`;
}

export function insertNodeIntoBundle(
  bundle: JsonUiPackageBundle,
  parentPath: string,
  nodeFactory: (uniqueId: string) => JsonUiNode,
  insertIndex?: number,
  preferredId?: string,
): { bundle: JsonUiPackageBundle; newPath: string | null } {
  let working = bundle;
  const parentNode = findNodeInBundle(working, parentPath);
  if (!parentNode) {
    return { bundle, newPath: null };
  }

  const probe = nodeFactory('probe');
  const basePrefix =
    probe.type === 'templateRef' && probe.templateId ? probe.templateId : probe.type;
  let uniqueId: string;
  const explicitId = typeof preferredId === 'string' ? preferredId.trim() : '';
  if (explicitId) {
    const siblings = Array.isArray(parentNode.children) ? parentNode.children : [];
    if (siblings.some((ch) => ch.id === explicitId)) {
      throw new Error(`Node ID '${explicitId}' already exists under '${parentPath}'`);
    }
    uniqueId = explicitId;
  } else {
    uniqueId = generateUniqueChildId(parentNode, basePrefix);
  }
  let finalNode = nodeFactory(uniqueId);

  if (finalNode.type === 'image' && finalNode.imageProps?.src === '${image.studio_placeholder}') {
    working = ensurePlaceholderImageInBundle(working);
  }

  // Ensure button child label IDs don't clash if any
  if (finalNode.type === 'button' && Array.isArray(finalNode.children)) {
    finalNode = {
      ...finalNode,
      children: finalNode.children.map((ch, idx) => ({
        ...ch,
        id: ch.id || `${uniqueId}_child_${idx}`,
      })),
    };
  }

  // Ensure default events[].action values on newly inserted widgets never collide across screens
  finalNode = dedupeClonedSubtreeActions(finalNode, collectUsedActionsInBundle(working));

  let createdPath: string | null = null;
  const updated = updateNodeInBundle(working, parentPath, (targetParent) => {
    const children = Array.isArray(targetParent.children) ? [...targetParent.children] : [];
    const pos =
      insertIndex !== undefined
        ? Math.max(0, Math.min(children.length, insertIndex))
        : children.length;
    children.splice(pos, 0, finalNode);
    createdPath = `${parentPath}/${uniqueId}`;
    return {
      ...targetParent,
      children,
    };
  });

  return { bundle: updated, newPath: createdPath };
}

export function createScreenInBundle(
  bundle: JsonUiPackageBundle,
  requestedId: string,
  layoutType: 'none' | 'flex' = 'none',
): { bundle: JsonUiPackageBundle; screenId: string } {
  const authoredScreens = listAuthoredScreensInBundle(bundle);
  const existingScreens = new Set(authoredScreens.map((screen) => screen.id));
  const cleanBase = requestedId.replace(/[^a-zA-Z0-9_]/g, '_') || 'screen';
  let screenId = cleanBase;
  let suffix = 2;
  while (existingScreens.has(screenId) || Object.hasOwn(bundle.files, `screens/${screenId}.json`)) {
    screenId = `${cleanBase}_${suffix++}`;
  }

  const hasBgCanvasConstant = listConstantsTokens(bundle).some(
    (t) => t.keyPath === 'colors.bgCanvas',
  );
  const existingScreenBg = authoredScreens
    .map((screen) => screen.node?.style?.bgColor ?? screen.style?.bgColor)
    .find((c) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c));
  const defaultScreenBg = hasBgCanvasConstant
    ? '${constant.colors.bgCanvas}'
    : (existingScreenBg ?? '#090E17');

  const filePath = `screens/${screenId}.json`;
  const nextFiles = structuredClone(bundle.files);
  nextFiles[filePath] = {
    type: 'viewScreen',
    id: screenId,
    mountMode: 'dynamic',
    style: {
      bgColor: defaultScreenBg,
      padding: '16dp',
    },
    layout:
      layoutType === 'flex'
        ? {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'start',
            crossAlign: 'stretch',
            gap: '12dp',
          }
        : { type: 'none' },
    placement: {
      mode: 'absolute',
      x: 0,
      y: 0,
      width: 'match',
      height: 'match',
    },
    children: [],
  } satisfies JsonUiScreenAsset;

  ensureRootAssetRegistered(nextFiles, filePath, false);

  // Also register in flows/main.json if present
  const flowRaw = nextFiles['flows/main.json'];
  if (flowRaw && typeof flowRaw === 'object') {
    const flowObj = structuredClone(flowRaw) as { screens?: string[] };
    const scrList = Array.isArray(flowObj.screens) ? [...flowObj.screens] : [];
    if (!scrList.includes(screenId)) {
      scrList.push(screenId);
      flowObj.screens = scrList;
      nextFiles['flows/main.json'] = flowObj;
    }
  }

  return {
    bundle: withBinaryAssets(nextFiles, bundle),
    screenId,
  };
}

export type ScreenSkeletonPreset = 'none' | 'flex' | 'detail' | 'cards';

export function createScreenFromSkeletonInBundle(
  bundle: JsonUiPackageBundle,
  skeleton: ScreenSkeletonPreset,
  resolution?: CanvasResolution,
): { bundle: JsonUiPackageBundle; screenId: string } {
  if (skeleton === 'none' || skeleton === 'flex') {
    return createScreenInBundle(
      bundle,
      skeleton === 'flex' ? 'flex_screen' : 'free_screen',
      skeleton,
    );
  }

  const baseId = skeleton === 'detail' ? 'detail_page' : 'control_cards';
  const created = createScreenInBundle(bundle, baseId, 'flex');
  const screenId = created.screenId;
  const tokens = listConstantsTokens(created.bundle);
  const hasToken = (k: string) => tokens.some((t) => t.keyPath === k);
  const cardBg = hasToken('colors.surfaceCard') ? '${constant.colors.surfaceCard}' : '#152036';
  const borderCol = hasToken('colors.borderSubtle') ? '${constant.colors.borderSubtle}' : '#263754';
  const primaryTxt = hasToken('colors.textPrimary') ? '${constant.colors.textPrimary}' : '#F8FAFC';
  const secondaryTxt = hasToken('colors.textSecondary')
    ? '${constant.colors.textSecondary}'
    : '#94A3B8';

  const screens = listResolvedStudioAssets(bundle, 'viewScreen', resolution);
  const flows = listScreenFlowsInBundle(bundle, resolution);
  const homeScreenId =
    flows.find(({ flow }) => screens.some(({ asset }) => asset.id === flow.initial))?.flow
      .initial ?? screens[0]?.asset.id;

  const headerNode: JsonUiNode = {
    type: 'container',
    id: 'page_header',
    style: { padding: '0dp' },
    layout: {
      type: 'flex',
      flexFlow: 'row',
      mainAlign: 'spaceBetween',
      crossAlign: 'center',
      gap: '8dp',
    },
    placement: { mode: 'flow', width: 'match', height: 'wrap' },
    children: [
      {
        type: 'label',
        id: 'page_title',
        labelProps: { text: skeleton === 'detail' ? '设备详情' : '场景与设备控制' },
        style: { font: '${font.zh_CN}', fontSize: 18, textColor: primaryTxt },
        placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
      },
      {
        type: 'button',
        id: 'back_home_btn',
        style: {
          bgColor: '#1E293B',
          borderColor: borderCol,
          borderWidth: '1dp',
          radius: '10dp',
          paddingLeft: '12dp',
          paddingRight: '12dp',
          paddingTop: '6dp',
          paddingBottom: '6dp',
        },
        stateStyles: { pressed: { bgColor: '#334155' } },
        layout: { type: 'flex', flexFlow: 'row', mainAlign: 'center', crossAlign: 'center' },
        placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
        children: [
          {
            type: 'label',
            id: 'back_home_lbl',
            labelProps: { text: '← 返回首页' },
            style: { font: '${font.zh_CN}', fontSize: 13, textColor: primaryTxt },
            placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
          },
        ],
      },
    ],
  };

  const bodyNodes: JsonUiNode[] =
    skeleton === 'detail'
      ? [
          {
            type: 'container',
            id: 'main_card',
            style: {
              bgColor: cardBg,
              borderColor: borderCol,
              borderWidth: '1dp',
              radius: '14dp',
              padding: '16dp',
            },
            layout: {
              type: 'flex',
              flexFlow: 'column',
              mainAlign: 'start',
              crossAlign: 'stretch',
              gap: '12dp',
            },
            placement: { mode: 'flow', width: 'match', height: 'wrap', flexGrow: 1 },
            children: [
              {
                type: 'container',
                id: 'power_row',
                style: { padding: '0dp' },
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'spaceBetween',
                  crossAlign: 'center',
                },
                placement: { mode: 'flow', width: 'match', height: 'wrap' },
                children: [
                  {
                    type: 'label',
                    id: 'power_lbl',
                    labelProps: { text: '主开关控制' },
                    style: { font: '${font.zh_CN}', fontSize: 15, textColor: primaryTxt },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'switch',
                    id: 'power_sw',
                    toggleProps: { checked: true },
                    style: { bgColor: '#334155', radius: '14dp' },
                    partStyles: {
                      indicator: {
                        style: { bgColor: '#334155', radius: '14dp' },
                        stateStyles: { checked: { bgColor: '#34D399' } },
                      },
                      knob: { style: { bgColor: '#F8FAFC', radius: '12dp' } },
                    },
                    placement: { mode: 'flow', width: '50dp', height: '26dp' },
                  },
                ],
              },
              {
                type: 'label',
                id: 'level_lbl',
                labelProps: { text: '强度调节' },
                style: { font: '${font.zh_CN}', fontSize: 13, textColor: secondaryTxt },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
              {
                type: 'slider',
                id: 'level_slider',
                rangeProps: { min: 0, max: 100, value: 65, step: 1 },
                style: { bgColor: '#1E293B', radius: '6dp' },
                partStyles: {
                  indicator: { style: { bgColor: '#38BDF8', radius: '6dp' } },
                  knob: { style: { bgColor: '#F8FAFC', radius: '10dp', padding: '4dp' } },
                },
                placement: { mode: 'flow', width: 'match', height: '14dp' },
              },
            ],
          },
        ]
      : [
          {
            type: 'container',
            id: 'cards_grid',
            style: { padding: '0dp' },
            layout: {
              type: 'grid',
              gridTemplateColumns: ['match', 'match'],
              gridTemplateRows: ['wrap'],
              gap: '12dp',
            },
            placement: { mode: 'flow', width: 'match', height: 'wrap', flexGrow: 1 },
            children: [
              {
                type: 'container',
                id: 'card_1',
                style: {
                  bgColor: cardBg,
                  borderColor: borderCol,
                  borderWidth: '1dp',
                  radius: '14dp',
                  padding: '14dp',
                },
                layout: {
                  type: 'flex',
                  flexFlow: 'column',
                  mainAlign: 'spaceBetween',
                  crossAlign: 'start',
                  gap: '10dp',
                },
                placement: { mode: 'flow', width: 'match', height: '110dp' },
                children: [
                  {
                    type: 'label',
                    id: 'card_1_title',
                    labelProps: { text: '主灯照明' },
                    style: { font: '${font.zh_CN}', fontSize: 15, textColor: primaryTxt },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'switch',
                    id: 'card_1_sw',
                    toggleProps: { checked: true },
                    style: { bgColor: '#334155', radius: '14dp' },
                    partStyles: {
                      indicator: {
                        style: { bgColor: '#334155', radius: '14dp' },
                        stateStyles: { checked: { bgColor: '#34D399' } },
                      },
                      knob: { style: { bgColor: '#F8FAFC', radius: '12dp' } },
                    },
                    placement: { mode: 'flow', width: '48dp', height: '26dp' },
                  },
                ],
              },
              {
                type: 'container',
                id: 'card_2',
                style: {
                  bgColor: cardBg,
                  borderColor: borderCol,
                  borderWidth: '1dp',
                  radius: '14dp',
                  padding: '14dp',
                },
                layout: {
                  type: 'flex',
                  flexFlow: 'column',
                  mainAlign: 'spaceBetween',
                  crossAlign: 'start',
                  gap: '10dp',
                },
                placement: { mode: 'flow', width: 'match', height: '110dp' },
                children: [
                  {
                    type: 'label',
                    id: 'card_2_title',
                    labelProps: { text: '氛围灯带' },
                    style: { font: '${font.zh_CN}', fontSize: 15, textColor: primaryTxt },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'switch',
                    id: 'card_2_sw',
                    toggleProps: { checked: false },
                    style: { bgColor: '#334155', radius: '14dp' },
                    partStyles: {
                      indicator: {
                        style: { bgColor: '#334155', radius: '14dp' },
                        stateStyles: { checked: { bgColor: '#34D399' } },
                      },
                      knob: { style: { bgColor: '#F8FAFC', radius: '12dp' } },
                    },
                    placement: { mode: 'flow', width: '48dp', height: '26dp' },
                  },
                ],
              },
            ],
          },
        ];

  let next = updateNodeInBundle(created.bundle, `/${screenId}`, (root) => ({
    ...root,
    children: [headerNode, ...bodyNodes],
  }));

  if (homeScreenId && homeScreenId !== screenId) {
    next = wireWidgetNavigateToScreen(
      next,
      `/${screenId}/page_header/back_home_btn`,
      homeScreenId,
      { resolution },
    ).bundle;
  }

  return { bundle: next, screenId };
}

/**
 * Duplicates an entire screen (including layout, styles, widgets, and remapped outgoing flow
 * transitions) with automatically deduplicated globally-unique action identifiers.
 */
export function duplicateScreenInBundle(
  bundle: JsonUiPackageBundle,
  sourceScreenId: string,
  resolution?: CanvasResolution,
): { bundle: JsonUiPackageBundle; newScreenId: string | null } {
  const allScreens = listAuthoredScreensInBundle(bundle);
  const resolvedSource = resolution
    ? resolveStudioAsset(bundle, 'viewScreen', sourceScreenId, resolution, { omitAmbiguous: true })
    : undefined;
  const source = resolution
    ? resolvedSource?.asset
    : allScreens.find((screen) => screen.id === sourceScreenId);
  if (!source) return { bundle, newScreenId: null };

  const existingIds = new Set(allScreens.map((screen) => screen.id));
  const dupScreenScopes = listManifestScopes(bundle);
  const dupScreenConstantSets: Array<Record<string, unknown> | undefined> = [
    ...(dupScreenScopes.length > 0
      ? dupScreenScopes.map((s) => s.constants)
      : [getStudioConstants(bundle, resolution ?? { width: 480, height: 480, density: 1 })]),
    ...collectRawConstantMaps(bundle),
  ];
  for (const scope of dupScreenScopes) {
    for (const asset of scope.assets) {
      if (isPropertyMap(asset) && asset.type === 'viewScreen' && typeof asset.id === 'string') {
        const resolvedId = resolveStudioString(asset.id, scope.constants, resolution);
        if (resolvedId) existingIds.add(resolvedId);
        const chainedId = resolveConstantChain(asset.id, scope.constants);
        if (chainedId) existingIds.add(chainedId);
      }
    }
  }
  // Also resolve constant-backed screen IDs from unregistered/orphan screen files in bundle.files
  for (const screen of allScreens) {
    for (const constants of dupScreenConstantSets) {
      const resolvedId = resolveStudioString(screen.id, constants, resolution);
      if (resolvedId) existingIds.add(resolvedId);
      const chainedId = resolveConstantChain(screen.id, constants);
      if (chainedId) existingIds.add(chainedId);
    }
  }
  const existingNormalizedPaths = new Set(
    Object.keys(bundle.files)
      .map((fp) => normalizeAssetPath(fp)?.toLowerCase())
      .filter((p): p is string => Boolean(p)),
  );
  const rootBase = sourceScreenId.replace(/_\d+$/, '') || sourceScreenId;
  let suffix = 2;
  let newScreenId = `${rootBase}_${suffix}`;
  while (
    existingIds.has(newScreenId) ||
    existingNormalizedPaths.has(`screens/${newScreenId}.json`.toLowerCase())
  ) {
    suffix++;
    newScreenId = `${rootBase}_${suffix}`;
  }

  const usedActions = collectUsedActionsInBundle(bundle);
  const actionRemap = new Map<string, string[]>();
  const clonedScreen = structuredClone(source);
  clonedScreen.id = newScreenId;

  const rewritePathForDuplicatedScreen = (raw: string): string => {
    if (raw === `/${sourceScreenId}`) return `/${newScreenId}`;
    if (raw.startsWith(`/${sourceScreenId}/`)) {
      return `/${newScreenId}/${raw.slice(sourceScreenId.length + 2)}`;
    }
    return raw;
  };

  const rewriteEventsTargets = (events?: JsonUiEventBinding[]) => {
    if (!Array.isArray(events)) return;
    for (const ev of events) {
      if (!ev || !Array.isArray(ev.effects)) continue;
      for (const eff of ev.effects) {
        if (!eff) continue;
        if (typeof eff.target === 'string') {
          eff.target = rewritePathForDuplicatedScreen(eff.target);
        }
        if (Array.isArray(eff.updates)) {
          for (const upd of eff.updates) {
            if (upd && typeof upd.target === 'string') {
              upd.target = rewritePathForDuplicatedScreen(upd.target);
            }
          }
        }
      }
    }
  };

  const rewriteSubtree = (node: JsonUiNode): JsonUiNode => {
    const deduped = dedupeClonedSubtreeActions(node, usedActions, actionRemap);
    const fixScreenRefs = (cur: JsonUiNode) => {
      if (cur.keyboardProps?.targetTextInput) {
        cur.keyboardProps.targetTextInput = rewritePathForDuplicatedScreen(
          String(cur.keyboardProps.targetTextInput),
        );
      }
      if (cur.placement?.relativeTo && typeof cur.placement.relativeTo === 'string') {
        cur.placement.relativeTo = rewritePathForDuplicatedScreen(cur.placement.relativeTo);
      }
      rewriteEventsTargets(cur.events);
      if (cur.overrides && typeof cur.overrides === 'object') {
        for (const ov of Object.values(cur.overrides)) {
          if (ov && typeof ov === 'object') {
            const ovObj = ov as {
              events?: JsonUiEventBinding[];
              keyboardProps?: { targetTextInput?: string };
              placement?: { relativeTo?: string };
            };
            rewriteEventsTargets(ovObj.events);
            if (ovObj.keyboardProps?.targetTextInput) {
              ovObj.keyboardProps.targetTextInput = rewritePathForDuplicatedScreen(
                String(ovObj.keyboardProps.targetTextInput),
              );
            }
            if (ovObj.placement?.relativeTo && typeof ovObj.placement.relativeTo === 'string') {
              ovObj.placement.relativeTo = rewritePathForDuplicatedScreen(
                ovObj.placement.relativeTo,
              );
            }
          }
        }
      }
      if (Array.isArray(cur.children)) {
        for (const ch of cur.children) fixScreenRefs(ch);
      }
      if (cur.slots) {
        for (const slot of Object.values(cur.slots)) {
          if (Array.isArray(slot)) {
            for (const ch of slot) fixScreenRefs(ch);
          }
        }
      }
    };
    fixScreenRefs(deduped);
    return deduped;
  };

  if (clonedScreen.node) {
    clonedScreen.node = rewriteSubtree(clonedScreen.node);
    clonedScreen.node.id = newScreenId;
  } else {
    const rootAsNode = rewriteSubtree(clonedScreen as unknown as JsonUiNode);
    if (rootAsNode.events) {
      (clonedScreen as unknown as JsonUiNode).events = rootAsNode.events;
    }
    if (Array.isArray(rootAsNode.children)) {
      clonedScreen.children = rootAsNode.children;
    }
  }

  const newFilePath = `screens/${newScreenId}.json`;
  const nextFiles = { ...bundle.files };
  nextFiles[newFilePath] = clonedScreen;
  const authoredSource = resolvedSource
    ? getStudioAssetAtLocation(bundle, resolvedSource.location)
    : source;
  const scopes = new Set(
    listManifestAssets(bundle)
      .filter(({ asset }) => asset === authoredSource)
      .map(({ location }) => location.variantIndex),
  );
  const baseClone = scopes.size === 0 || scopes.has(undefined);
  for (const scope of baseClone ? [undefined] : scopes) {
    ensureRootAssetRegistered(nextFiles, newFilePath, false, scope);
  }

  let next = withBinaryAssets(nextFiles, bundle);
  const allManifestScopes = listManifestScopes(next);
  const manifestScopes = baseClone ? [] : allManifestScopes;
  // Register in screenFlow and clone outgoing transitions from sourceScreenId using remapped actions
  const allAuthoredFlows = listAuthoredScreenFlowsInBundle(next);
  const owningFlowsForSource = allAuthoredFlows.filter(
    ({ flow }) => Array.isArray(flow.screens) && flow.screens.includes(sourceScreenId),
  );
  for (const entry of owningFlowsForSource) {
    const { flow } = entry;
    if (
      manifestScopes.some(({ assets }) => assets.includes(flow) && !assets.includes(clonedScreen))
    )
      continue;
    const flowCopy = structuredClone(flow);
    if (!flowCopy.screens.includes(newScreenId)) {
      flowCopy.screens.push(newScreenId);
    }
    const extraTransitions: JsonUiScreenFlowTransition[] = [];
    const transitions = Array.isArray(flowCopy.transitions) ? flowCopy.transitions : [];
    const emittedActionsForFlow = new Set<string>();
    const scopesContainingFlow = allManifestScopes.filter(({ assets }) => assets.includes(flow));
    const scopedFlows = owningFlowsForSource
      .filter(({ flow: candidate }) => {
        if (
          manifestScopes.some(
            ({ assets }) => assets.includes(candidate) && !assets.includes(clonedScreen),
          )
        ) {
          return false;
        }
        if (scopesContainingFlow.length === 0) return true;
        return scopesContainingFlow.some(({ assets }) => assets.includes(candidate));
      })
      .map(({ flow: candidate }) => candidate);
    for (const [oldAction, mappedList] of actionRemap.entries()) {
      const globalEffective = resolveScreenFlowTransitionForSource(
        scopedFlows,
        sourceScreenId,
        oldAction,
      );
      const localEffective = resolveScreenFlowTransitionForSource(
        [flowCopy],
        sourceScreenId,
        oldAction,
      );
      if (!globalEffective || !localEffective || localEffective.to !== globalEffective.to) continue;
      for (const mappedAction of mappedList) {
        if (emittedActionsForFlow.has(mappedAction)) continue;
        emittedActionsForFlow.add(mappedAction);
        extraTransitions.push({
          from: [newScreenId],
          action: mappedAction,
          to: globalEffective.to,
        });
      }
    }
    if (extraTransitions.length > 0) {
      flowCopy.transitions = [...transitions, ...extraTransitions];
    }
    next = replaceScreenFlowInBundle(next, entry, flowCopy);
  }

  return {
    bundle: next,
    newScreenId,
  };
}

function checkScreenFlowReferencesForEdit(
  bundle: JsonUiPackageBundle,
  target: ResolvedStudioAsset<JsonUiScreenAsset>,
  operation: 'rename' | 'delete',
  newScreenId?: string,
): string | undefined {
  const screenId = target.asset.id;
  const { scopes, truncated } = listManifestValidationScopes(bundle);
  if (truncated) {
    return `Cannot ${operation} screen '${screenId}': too many manifest combinations to verify screenFlow references.`;
  }
  if (
    target.location.authoredId &&
    scopesForAsset(scopes, target.location).some(
      ({ constants }) => resolveStudioString(target.location.authoredId!, constants) !== screenId,
    )
  ) {
    return `Cannot ${operation} screen '${screenId}': its authored ID varies or cannot be resolved across its variants.`;
  }
  for (const { entries, constants } of scopes) {
    for (const { asset, location } of entries) {
      const screen = asset as Partial<JsonUiScreenAsset>;
      if (screen.type !== 'viewScreen' || typeof screen.id !== 'string') continue;
      if (sameAssetDefinition(location, target.location)) continue;
      const resolved = resolveStudioString(screen.id, constants);
      if (resolved === screenId) {
        return `Cannot ${operation} screen '${screenId}': another variant defines the same screen ID.`;
      }
      if (newScreenId && resolved === newScreenId) {
        return `Cannot rename screen '${screenId}': screen ID '${newScreenId}' already exists.`;
      }
    }
  }

  const registeredAssets = new Set(listManifestAssets(bundle).map(({ asset }) => asset));
  for (const { flow, location } of listAuthoredScreenFlowsInBundle(bundle)) {
    const flowScopes = scopesForAsset(scopes, location);
    if (flowScopes.length === 0 && !registeredAssets.has(flow)) {
      flowScopes.push(listManifestScopes(bundle)[0]);
    }
    for (const { constants, label } of flowScopes) {
      const matchesOrUnresolved = (value: unknown): boolean => {
        const resolved = resolveStudioConstant(value, constants);
        if (Array.isArray(resolved)) return resolved.some(matchesOrUnresolved);
        const id =
          typeof resolved === 'string' ? resolveStudioString(resolved, constants) : undefined;
        return id === undefined || id === screenId;
      };
      const blockingToken = (value: unknown): string | undefined => {
        if (Array.isArray(value)) {
          for (const item of value) {
            const token = blockingToken(item);
            if (token) return token;
          }
        }
        return typeof value === 'string' && value.includes('${') && matchesOrUnresolved(value)
          ? value
          : undefined;
      };
      const authoredTransitions: unknown = flow.transitions;
      const listRef = typeof authoredTransitions === 'string' ? authoredTransitions : undefined;
      const transitions = resolveStudioConstant(authoredTransitions, constants);
      let token = blockingToken(flow.initial) ?? blockingToken(flow.screens);
      if (Array.isArray(transitions)) {
        for (const entry of transitions) {
          const entryRef = typeof entry === 'string' ? entry : undefined;
          const transition = resolveStudioConstant(entry, constants);
          const reference = listRef ?? entryRef;
          if (!isPropertyMap(transition)) {
            token ??= reference;
            continue;
          }
          const ids = [transition.to, ...(transition.from === undefined ? [] : [transition.from])];
          token ??=
            reference && ids.some(matchesOrUnresolved)
              ? reference
              : ids.map(blockingToken).find(Boolean);
        }
      } else {
        token ??= listRef;
      }
      if (token) {
        return `Cannot ${operation} screen '${screenId}': screenFlow '${flow.id}' contains a screen reference expression '${token}' that may resolve to this ID in ${label}. Use explicit screen IDs before editing.`;
      }
    }
  }
  return undefined;
}

export function renameScreenInBundle(
  bundle: JsonUiPackageBundle,
  oldScreenId: string,
  requestedNewId: string,
  resolution?: CanvasResolution,
): { bundle: JsonUiPackageBundle; newScreenId: string | null; error?: string } {
  const cleanNewId = requestedNewId.trim();
  if (!cleanNewId) {
    return {
      bundle,
      newScreenId: null,
      error: localize('页面 ID 不能为空', 'Screen ID cannot be empty'),
    };
  }
  if (!/^[a-zA-Z0-9_]+$/.test(cleanNewId)) {
    return {
      bundle,
      newScreenId: null,
      error: localize(
        '页面 ID 仅支持字母、数字与下划线',
        'Screen ID may only contain letters, numbers, and underscores',
      ),
    };
  }
  if (cleanNewId === oldScreenId) {
    return { bundle, newScreenId: oldScreenId };
  }

  const allScreens = listAuthoredScreensInBundle(bundle);
  if (allScreens.filter((screen) => screen.id === oldScreenId).length > 1) {
    return {
      bundle,
      newScreenId: null,
      error: localize(
        `页面 "${oldScreenId}" 的 ID 由多个变体共用`,
        `Screen ID "${oldScreenId}" is shared across multiple variants`,
      ),
    };
  }
  const target = resolveStudioAsset(bundle, 'viewScreen', oldScreenId, resolution, {
    omitAmbiguous: true,
  });
  if (!target) {
    return {
      bundle,
      newScreenId: null,
      error: localize(`未找到页面 "${oldScreenId}"`, `Screen "${oldScreenId}" not found`),
    };
  }
  if (allScreens.some((screen) => screen.id === cleanNewId)) {
    return {
      bundle,
      newScreenId: null,
      error: localize(
        `已存在页面 ID "${cleanNewId}"`,
        `Screen ID "${cleanNewId}" already exists`,
      ),
    };
  }
  const flowReferenceError = checkScreenFlowReferencesForEdit(bundle, target, 'rename', cleanNewId);
  if (flowReferenceError) return { bundle, newScreenId: null, error: flowReferenceError };

  const clonedScreen = structuredClone(target.asset);
  clonedScreen.id = cleanNewId;
  if (clonedScreen.node) {
    clonedScreen.node.id = cleanNewId;
  }

  const oldScreenPrefix = `/${oldScreenId}/`;
  const rewriteScreenTarget = (raw: string): string => {
    if (raw.startsWith(oldScreenPrefix)) {
      return `/${cleanNewId}/${raw.slice(oldScreenPrefix.length)}`;
    }
    if (raw === `/${oldScreenId}`) {
      return `/${cleanNewId}`;
    }
    return raw;
  };
  const rewriteScreenEvents = (events?: JsonUiEventBinding[]) => {
    if (!Array.isArray(events)) return;
    for (const ev of events) {
      if (!ev || !Array.isArray(ev.effects)) continue;
      for (const eff of ev.effects) {
        if (!eff) continue;
        if (typeof eff.target === 'string') {
          eff.target = rewriteScreenTarget(eff.target);
        }
        if (Array.isArray(eff.updates)) {
          for (const upd of eff.updates) {
            if (upd && typeof upd.target === 'string') {
              upd.target = rewriteScreenTarget(upd.target);
            }
          }
        }
      }
    }
  };
  const patchScreenNodeRefs = (node: JsonUiNode) => {
    if (node.keyboardProps?.targetTextInput) {
      node.keyboardProps.targetTextInput = rewriteScreenTarget(
        String(node.keyboardProps.targetTextInput),
      );
    }
    if (node.placement?.relativeTo && typeof node.placement.relativeTo === 'string') {
      node.placement.relativeTo = rewriteScreenTarget(node.placement.relativeTo);
    }
    rewriteScreenEvents(node.events);
    if (node.overrides && typeof node.overrides === 'object') {
      for (const ov of Object.values(node.overrides)) {
        if (ov && typeof ov === 'object') {
          const ovObj = ov as {
            events?: JsonUiEventBinding[];
            keyboardProps?: { targetTextInput?: string };
            placement?: { relativeTo?: string };
          };
          rewriteScreenEvents(ovObj.events);
          if (ovObj.keyboardProps?.targetTextInput) {
            ovObj.keyboardProps.targetTextInput = rewriteScreenTarget(
              String(ovObj.keyboardProps.targetTextInput),
            );
          }
          if (ovObj.placement?.relativeTo && typeof ovObj.placement.relativeTo === 'string') {
            ovObj.placement.relativeTo = rewriteScreenTarget(ovObj.placement.relativeTo);
          }
        }
      }
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) patchScreenNodeRefs(ch);
    }
    if (node.slots) {
      for (const slot of Object.values(node.slots)) {
        if (Array.isArray(slot)) {
          for (const ch of slot) patchScreenNodeRefs(ch);
        }
      }
    }
  };
  if (clonedScreen.node) {
    patchScreenNodeRefs(clonedScreen.node);
  } else if (Array.isArray(clonedScreen.children)) {
    for (const ch of clonedScreen.children) patchScreenNodeRefs(ch);
  }

  let next = replaceResolvedStudioAsset(bundle, target, clonedScreen);
  if ('filePath' in target.location) {
    const oldFilePath = target.location.filePath;
    const newFilePath = `screens/${cleanNewId}.json`;
    if (oldFilePath !== newFilePath) {
      const normalizedNew = (normalizeAssetPath(newFilePath) ?? newFilePath).toLowerCase();
      const normalizedOld = (normalizeAssetPath(oldFilePath) ?? oldFilePath).toLowerCase();
      const collides = Object.keys(next.files).some((fp) => {
        const norm = (normalizeAssetPath(fp) ?? fp).toLowerCase();
        return norm === normalizedNew && norm !== normalizedOld;
      });
      if (collides) {
        return {
          bundle,
          newScreenId: null,
          error: localize(
            `页面文件 "${newFilePath}" 已存在`,
            `Screen file "${newFilePath}" already exists`,
          ),
        };
      }
      delete next.files[oldFilePath];
      next.files[newFilePath] = clonedScreen;
      rewriteManifestFileRegistrations(next.files, oldFilePath, newFilePath);
    }
  }

  // Update all screenFlows
  for (const entry of listAuthoredScreenFlowsInBundle(next)) {
    const { flow } = entry;
    const flowCopy = structuredClone(flow);
    if (Array.isArray(flowCopy.screens)) {
      flowCopy.screens = flowCopy.screens.map((sid) => (sid === oldScreenId ? cleanNewId : sid));
    }
    if (flowCopy.initial === oldScreenId) {
      flowCopy.initial = cleanNewId;
    }
    if (Array.isArray(flowCopy.transitions)) {
      flowCopy.transitions = flowCopy.transitions.map((tr) =>
        isFlowTransition(tr)
          ? {
              ...tr,
              from: Array.isArray(tr.from)
                ? tr.from.map((f) => (f === oldScreenId ? cleanNewId : f))
                : tr.from,
              to: tr.to === oldScreenId ? cleanNewId : tr.to,
            }
          : tr,
      );
    }
    next = replaceScreenFlowInBundle(next, entry, flowCopy);
  }

  return {
    bundle: next,
    newScreenId: cleanNewId,
  };
}

export function deleteScreenFromBundle(
  bundle: JsonUiPackageBundle,
  screenId: string,
  resolution?: CanvasResolution,
): {
  bundle: JsonUiPackageBundle;
  nextActiveScreenId: string | null;
  removedTransitionsCount: number;
  error?: string;
} {
  const fail = (error: string) => ({
    bundle,
    nextActiveScreenId: screenId,
    removedTransitionsCount: 0,
    error,
  });
  const screens = listAuthoredScreensInBundle(bundle);
  if (screens.filter((screen) => screen.id === screenId).length > 1) {
    return fail(
      `Cannot delete screen '${screenId}' with multiple variant definitions and a shared screen ID.`,
    );
  }
  const target = resolveStudioAsset(bundle, 'viewScreen', screenId, resolution, {
    omitAmbiguous: true,
  });
  if (!target) {
    return fail(`Screen '${screenId}' not found or ambiguous at this canvas resolution.`);
  }
  const flowReferenceError = checkScreenFlowReferencesForEdit(bundle, target, 'delete');
  if (flowReferenceError) return fail(flowReferenceError);

  const authoredTarget = getStudioAssetAtLocation(bundle, target.location);
  const { scopes, truncated, exact } = listManifestValidationScopes(bundle);
  if (truncated) {
    return fail(
      `Cannot delete screen '${screenId}': too many manifest combinations to verify that each retains a page.`,
    );
  }
  for (const { label, assets } of scopes) {
    if (
      assets.includes(authoredTarget) &&
      !assets.some(
        (asset) =>
          asset !== authoredTarget && (asset as Partial<JsonUiScreenAsset>).type === 'viewScreen',
      )
    ) {
      return fail(
        `Cannot delete screen '${screenId}': ${label} must keep at least one top-level screen.`,
      );
    }
  }
  if (!exact) {
    const isRemainingFixedScreen = (asset: unknown) => {
      if (asset === authoredTarget || !isPropertyMap(asset) || asset.type !== 'viewScreen')
        return false;
      return typeof asset.id === 'string' && asset.id.length > 0 && !asset.id.includes('${');
    };
    const hasBaseFallback = listManifestScopes(bundle)[0].assets.some(isRemainingFixedScreen);
    if (!hasBaseFallback) {
      const registrations = listManifestAssets(bundle);
      const targetRegistrations = registrations.filter(({ location }) =>
        sameAssetDefinition(location, target.location),
      );
      // A page registered beside the target in the same variant is also guaranteed
      // to load whenever that registration loads the target.
      const hasSameVariantFallback =
        targetRegistrations.length > 0 &&
        targetRegistrations.every(({ location }) =>
          registrations.some(
            ({ asset, location: other }) =>
              other.variantIndex === location.variantIndex && isRemainingFixedScreen(asset),
          ),
        );
      if (!hasSameVariantFallback) {
        return fail(
          `Cannot delete screen '${screenId}': variant coverage could not be verified. Keep another top-level screen with a fixed ID in base assets or beside the target in each registration.`,
        );
      }
    }
  }
  let fallbackScreenId = listResolvedStudioAssets(bundle, 'viewScreen', resolution).find(
    ({ asset }) => asset.id !== screenId,
  )?.asset.id;
  if (!fallbackScreenId && !resolution) {
    // A caller without a canvas size can use a page from any reachable scope.
    fallbackScreenId = scopes.flatMap(({ assets, constants }) =>
      assets.flatMap((asset) => {
        const screen = asset as Partial<JsonUiScreenAsset>;
        if (
          asset === authoredTarget ||
          screen.type !== 'viewScreen' ||
          typeof screen.id !== 'string'
        )
          return [];
        const id = resolveStudioString(screen.id, constants);
        return id ? [id] : [];
      }),
    )[0];
  }
  if (!fallbackScreenId)
    return fail(
      localize(
        '工程在当前画布分辨率下至少需要保留 1 个可确定的页面',
        'The project must keep at least one deterministic screen at the current canvas resolution',
      ),
    );

  let next = replaceResolvedStudioAsset(bundle, target, undefined);
  if ('filePath' in target.location)
    rewriteManifestFileRegistrations(next.files, target.location.filePath);

  let removedTransitionsCount = 0;
  for (const entry of listAuthoredScreenFlowsInBundle(next)) {
    const { flow: asset, location } = entry;
    const screens = Array.isArray(asset.screens)
      ? asset.screens.filter((sid) => sid !== screenId)
      : asset.screens;
    if (Array.isArray(screens) && asset.screens.length > 0 && screens.length === 0) {
      removedTransitionsCount += Array.isArray(asset.transitions) ? asset.transitions.length : 0;
      next = replaceScreenFlowInBundle(next, entry, undefined);
      if ('filePath' in location) rewriteManifestFileRegistrations(next.files, location.filePath);
      continue;
    }
    const flowCopy = { ...asset, screens };
    if (flowCopy.initial === screenId && Array.isArray(screens)) flowCopy.initial = screens[0];
    if (Array.isArray(asset.transitions)) {
      const cleaned: JsonUiScreenFlowTransition[] = [];
      for (const tr of asset.transitions) {
        if (!isFlowTransition(tr)) {
          cleaned.push(tr);
          continue;
        }
        if (tr.to === screenId) {
          removedTransitionsCount++;
          continue;
        }
        if (Array.isArray(tr.from) && tr.from.length > 0) {
          const nextFrom = tr.from.filter((f) => f !== screenId);
          if (nextFrom.length === 0) {
            removedTransitionsCount++;
            continue;
          }
          cleaned.push({ ...tr, from: nextFrom });
        } else {
          cleaned.push(tr);
        }
      }
      flowCopy.transitions = cleaned;
    }
    next = replaceScreenFlowInBundle(next, entry, flowCopy);
  }

  return {
    bundle: next,
    nextActiveScreenId: fallbackScreenId,
    removedTransitionsCount,
  };
}

interface EditableImageSetRef {
  dir: string;
  imgSet: JsonUiImageSetAsset;
  filePath?: string;
  inlineContainer?: unknown[];
}

function collectEditableImageSets(files: Record<string, unknown>): EditableImageSetRef[] {
  const result: EditableImageSetRef[] = [];
  const isImageSet = (value: unknown): value is JsonUiImageSetAsset =>
    Boolean(
      value &&
        typeof value === 'object' &&
        (value as { type?: string }).type === 'imageSet' &&
        Array.isArray((value as JsonUiImageSetAsset).images),
    );
  for (const [filePath, raw] of Object.entries(files)) {
    if (isImageSet(raw)) {
      result.push({ dir: getImageSetDir(filePath), imgSet: raw, filePath });
    }
  }
  const rootAsset = files['root.json'] as
    | { assets?: unknown[]; variants?: Array<{ assets?: unknown[] }> }
    | undefined;
  const collectInline = (entries: unknown) => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (isImageSet(entry)) {
        result.push({ dir: '', imgSet: entry, inlineContainer: entries });
      }
    }
  };
  collectInline(rootAsset?.assets);
  if (Array.isArray(rootAsset?.variants)) {
    for (const variant of rootAsset.variants) collectInline(variant?.assets);
  }
  return result;
}

export function replaceImageAssetInBundle(
  bundle: JsonUiPackageBundle,
  imageId: string,
  replacement: {
    fileName: string;
    bytes: Uint8Array;
    width: number;
    height: number;
  },
): { bundle: JsonUiPackageBundle; updatedRefs: number; error?: string } {
  const nextFiles = structuredClone(bundle.files);
  const nextBinary: Record<string, Uint8Array | string> = { ...bundle.binaryAssets };
  let found = false;

  const usedByOtherBinaryKeys = new Set<string>();
  const collectImageSetKeys = (dir: string, asset: unknown) => {
    if (
      asset &&
      typeof asset === 'object' &&
      (asset as { type?: string }).type === 'imageSet' &&
      Array.isArray((asset as JsonUiImageSetAsset).images)
    ) {
      for (const item of (asset as JsonUiImageSetAsset).images) {
        if (item.id === imageId) continue;
        const resolved = resolveImageBinaryKey(dir, item.src);
        if (resolved) usedByOtherBinaryKeys.add(resolved.toLowerCase());
      }
    }
  };
  for (const [fp, asset] of Object.entries(bundle.files)) {
    collectImageSetKeys(getImageSetDir(fp), asset);
  }
  const rootAsset = bundle.files['root.json'] as
    | { assets?: unknown[]; variants?: Array<{ assets?: unknown[] }> }
    | undefined;
  if (Array.isArray(rootAsset?.assets)) {
    for (const entry of rootAsset.assets) collectImageSetKeys('', entry);
  }
  if (Array.isArray(rootAsset?.variants)) {
    for (const variant of rootAsset.variants) {
      if (Array.isArray(variant?.assets)) {
        for (const entry of variant.assets) collectImageSetKeys('', entry);
      }
    }
  }

  const safeBase = replacement.fileName.replace(/^.*[\\/]/, '').replace(/[^a-zA-Z0-9._-]/g, '_');
  const desiredFileName = safeBase.toLowerCase().endsWith('.png') ? safeBase : `${imageId}.png`;
  const hasCollision = (dir: string, name: string) => {
    const resolved = resolveImageBinaryKey(dir, name);
    return (
      usedByOtherBinaryKeys.has(resolved.toLowerCase()) ||
      Object.prototype.hasOwnProperty.call(nextBinary, resolved)
    );
  };

  for (const { dir, imgSet } of collectEditableImageSets(nextFiles)) {
    const idx = imgSet.images.findIndex((i) => i.id === imageId);
    if (idx >= 0) {
      const prev = imgSet.images[idx];
      const prevCleanSrc = String(prev.src || '').replace(/^\.\//, '');
      const prevResolvedKey = resolveImageBinaryKey(dir, prevCleanSrc);
      let finalFileName = desiredFileName;
      const desiredResolvedKey = resolveImageBinaryKey(dir, finalFileName);
      if (
        usedByOtherBinaryKeys.has(desiredResolvedKey.toLowerCase()) ||
        (finalFileName !== prevCleanSrc && hasCollision(dir, finalFileName))
      ) {
        if (prevCleanSrc && !usedByOtherBinaryKeys.has(prevResolvedKey.toLowerCase())) {
          finalFileName = prevCleanSrc;
        } else {
          const stem = desiredFileName.replace(/\.png$/i, '');
          let candidate = `${stem}_${imageId}.png`;
          let suffix = 2;
          while (hasCollision(dir, candidate)) {
            candidate = `${stem}_${imageId}_${suffix++}.png`;
          }
          finalFileName = candidate;
        }
      }
      if (
        prevCleanSrc &&
        prevCleanSrc !== finalFileName &&
        !usedByOtherBinaryKeys.has(prevResolvedKey.toLowerCase())
      ) {
        delete nextBinary[prevResolvedKey];
        if (!dir && prev.src !== prevResolvedKey) {
          delete nextBinary[prev.src];
        }
      }
      imgSet.images[idx] = {
        ...prev,
        src: finalFileName,
        width: replacement.width,
        height: replacement.height,
      };
      nextBinary[resolveImageBinaryKey(dir, finalFileName)] = replacement.bytes;
      found = true;
      break;
    }
  }

  if (!found) {
    return {
      bundle,
      updatedRefs: 0,
      error: localize(`未找到图片资源 "${imageId}"`, `Image asset "${imageId}" not found`),
    };
  }

  const nextBundle: JsonUiPackageBundle = { files: nextFiles, binaryAssets: nextBinary };
  const usageMap = countImageUsagesInBundle(nextBundle);
  return {
    bundle: nextBundle,
    updatedRefs: usageMap.get(imageId) ?? 0,
  };
}

export function countTemplateUsagesInBundle(bundle: JsonUiPackageBundle): Map<string, number> {
  return analyzeTemplateUsagesInBundle(bundle).counts;
}

export function analyzeTemplateUsagesInBundle(bundle: JsonUiPackageBundle): {
  counts: Map<string, number>;
  hasUnresolvedTemplateRef: boolean;
} {
  const counts = new Map<string, number>();
  let constants: Map<string, unknown[]> | undefined;
  let hasUnresolvedTemplateRef = false;
  const visiting = new Set<string>();
  const walk = (value: unknown) => {
    if (typeof value === 'string' && value.includes('${')) {
      const path = getConstantReferencePath(value);
      const values = path
        ? (constants ??= buildConstantCandidatesMap(bundle)).get(path)
        : undefined;
      if (!path || !values?.length || visiting.has(path)) {
        hasUnresolvedTemplateRef = true;
        return;
      }
      visiting.add(path);
      values.forEach(walk);
      visiting.delete(path);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const node = value as JsonUiNode & { slots?: unknown };
    if (!node.type) {
      Object.values(node).forEach(walk);
      return;
    }
    if (node.type === 'templateRef') {
      if (
        typeof node.templateId === 'string' &&
        node.templateId &&
        !node.templateId.includes('${')
      ) {
        counts.set(node.templateId, (counts.get(node.templateId) ?? 0) + 1);
      } else {
        const { ids, unresolved } = resolveTemplateIdCandidates(
          node.templateId,
          (constants ??= buildConstantCandidatesMap(bundle)),
        );
        for (const id of ids) {
          counts.set(id, (counts.get(id) ?? 0) + 1);
        }
        if (unresolved) hasUnresolvedTemplateRef = true;
      }
    }
    if (node.slots && typeof node.slots === 'object') {
      Object.values(node.slots).forEach(walk);
    } else {
      walk(node.slots);
    }
    walk(node.children);
  };
  for (const raw of listAuthoredBundleAssets(bundle)) {
    const asset = raw as { type?: string; node?: unknown } | undefined;
    if (asset?.type === 'viewScreen' || asset?.type === 'viewTemplate') walk(asset.node ?? asset);
  }
  return { counts, hasUnresolvedTemplateRef };
}

function visitImageUsageNodes(node: JsonUiNode, onSrc: (src: unknown) => void): void {
  onSrc(node.imageProps?.src);
  if (node.overrides) {
    for (const ov of Object.values(node.overrides)) {
      if (ov && typeof ov === 'object') {
        onSrc((ov as { imageProps?: { src?: string } }).imageProps?.src);
      }
    }
  }
  if (Array.isArray(node.children)) {
    for (const ch of node.children) visitImageUsageNodes(ch, onSrc);
  }
  const templateRefSlots =
    node.templateRef && typeof node.templateRef === 'object'
      ? (node.templateRef as { slots?: Record<string, JsonUiNode[]> }).slots
      : undefined;
  for (const slotMap of [node.slots, templateRefSlots]) {
    if (!slotMap || typeof slotMap !== 'object') continue;
    for (const slot of Object.values(slotMap)) {
      if (Array.isArray(slot)) {
        for (const ch of slot) visitImageUsageNodes(ch, onSrc);
      }
    }
  }
}

function mergeRawConstantData(
  base: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(next)) {
    const prev = out[k];
    if (
      prev &&
      typeof prev === 'object' &&
      !Array.isArray(prev) &&
      v &&
      typeof v === 'object' &&
      !Array.isArray(v)
    ) {
      out[k] = mergeRawConstantData(
        prev as Record<string, unknown>,
        v as Record<string, unknown>,
      );
    } else {
      out[k] = v;
    }
  }
  return out;
}

function mergeRawConstantMapsForAssets(assets: readonly unknown[]): Record<string, unknown> {
  let merged: Record<string, unknown> = {};
  for (const asset of assets) {
    if (
      asset &&
      typeof asset === 'object' &&
      (asset as { type?: unknown }).type === 'constant' &&
      (asset as { data?: unknown }).data &&
      typeof (asset as { data?: unknown }).data === 'object' &&
      !Array.isArray((asset as { data?: unknown }).data)
    ) {
      merged = mergeRawConstantData(merged, (asset as { data: Record<string, unknown> }).data);
    }
  }
  return merged;
}

function resolveConstantChain(
  raw: string,
  constants: Record<string, unknown> | undefined,
  maxHops = 16,
): string | undefined {
  if (!constants) return undefined;
  let current: unknown = raw.trim();
  const visited = new Set<string>();
  let hops = 0;
  while (typeof current === 'string' && hops < maxHops) {
    const trimmed = current.trim();
    if (!getConstantReferencePath(trimmed)) {
      return hops > 0 ? trimmed : undefined;
    }
    if (visited.has(trimmed)) return undefined;
    visited.add(trimmed);
    const next = resolveStudioConstant(trimmed, constants);
    if (next === undefined || next === trimmed) return undefined;
    current = next;
    hops++;
  }
  return typeof current === 'string' && hops > 0 ? current.trim() : undefined;
}

function collectRawConstantMaps(bundle: JsonUiPackageBundle): Record<string, unknown>[] {
  const merged = mergeRawConstantMapsForAssets(listAuthoredBundleAssets(bundle));
  return Object.keys(merged).length > 0 ? [merged] : [];
}

function getPerScopeConstantSets(
  scopes: ReturnType<typeof listManifestScopes>,
): Array<Record<string, unknown> | undefined> {
  const sets: Array<Record<string, unknown> | undefined> = [];
  for (const scope of scopes) {
    if (scope.constants) sets.push(scope.constants);
    const rawMerged = mergeRawConstantMapsForAssets(scope.assets);
    if (Object.keys(rawMerged).length > 0) sets.push(rawMerged);
  }
  return sets;
}

function getScopedConstantSetsForAsset(
  scopes: ReturnType<typeof listManifestScopes>,
  fallbackSets: Array<Record<string, unknown> | undefined>,
  targetAsset: unknown,
  options?: { strictForOrphan?: boolean },
): Array<Record<string, unknown> | undefined> {
  const matchingScopes = scopes.filter((scope) => scope.assets.includes(targetAsset));
  if (matchingScopes.length === 0) {
    // Never merge unrelated variants into a single last-writer-wins map for orphan assets:
    // evaluate each scope independently (or empty when strictForOrphan is explicitly requested).
    return options?.strictForOrphan ? [] : fallbackSets;
  }
  const sets = getPerScopeConstantSets(matchingScopes);
  return sets.length > 0 ? sets : options?.strictForOrphan ? [] : fallbackSets;
}

function resolveImageValuesAcrossScopes(
  raw: string,
  constantSetsByScope: ReturnType<typeof getPerScopeConstantSets>[],
) {
  if (!raw.includes('${')) return { values: new Set([raw]), unresolved: false };
  const values = new Set<string>();
  let unresolved = false;
  for (const sets of constantSetsByScope) {
    // Expanded constants and raw chains are alternative ways to resolve the same scope.
    let resolved = false;
    for (const constants of sets) {
      const value = resolveStudioString(raw, constants) ?? resolveConstantChain(raw, constants);
      if (!value || value.includes('${')) continue;
      values.add(value);
      resolved = true;
    }
    if (!resolved) unresolved = true;
  }
  return { values, unresolved };
}

export function countImageUsagesInBundle(bundle: JsonUiPackageBundle): Map<string, number> {
  const counts = new Map<string, number>();
  const scopes = listManifestScopes(bundle);
  const fallbackConstantSets: Array<Record<string, unknown> | undefined> =
    scopes.length > 0
      ? getPerScopeConstantSets(scopes)
      : [
          getStudioConstants(bundle, { width: 480, height: 480, density: 1 }),
          ...collectRawConstantMaps(bundle),
        ];
  const makeRecorder =
    (constantSets: Array<Record<string, unknown> | undefined>) => (src: unknown) => {
      if (typeof src !== 'string') return;
      const trimmed = src.trim();
      const m = /^\$\{image\.([^}]+)\}$/.exec(trimmed);
      if (m) {
        counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
        return;
      }
      for (const constants of constantSets) {
        const resolved = resolveConstantChain(trimmed, constants);
        if (typeof resolved === 'string') {
          const rm = /^\$\{image\.([^}]+)\}$/.exec(resolved.trim());
          if (rm) {
            counts.set(rm[1], (counts.get(rm[1]) ?? 0) + 1);
            return;
          }
        }
      }
    };
  for (const asset of listAuthoredBundleAssets(bundle)) {
    if (!asset || typeof asset !== 'object') continue;
    const typed = asset as {
      type?: string;
      id?: string;
      node?: JsonUiNode;
      children?: JsonUiNode[];
    };
    const assetConstantSets = getScopedConstantSetsForAsset(scopes, fallbackConstantSets, asset);
    const recordSrc = makeRecorder(assetConstantSets);
    if (typed.type === 'viewScreen') {
      if (typed.node) visitImageUsageNodes(typed.node, recordSrc);
      if (Array.isArray(typed.children)) {
        for (const ch of typed.children) visitImageUsageNodes(ch, recordSrc);
      }
    } else if (typed.type === 'viewTemplate' && typed.node) {
      visitImageUsageNodes(typed.node, recordSrc);
    }
  }
  return counts;
}

function checkImageDeletionReferences(
  bundle: JsonUiPackageBundle,
  scopes: ReturnType<typeof listManifestScopes>,
  imageId: string,
  removedTokens: ReadonlySet<string>,
) {
  const fallbackConstantSets: Array<Record<string, unknown> | undefined> =
    scopes.length > 0
      ? getPerScopeConstantSets(scopes)
      : [
          getStudioConstants(bundle, { width: 480, height: 480, density: 1 }),
          ...collectRawConstantMaps(bundle),
        ];
  const checkRef = (
    node: JsonUiNode,
    constantSets: Array<Record<string, unknown> | undefined>,
  ): boolean => {
    let matched = false;
    visitImageUsageNodes(node, (src) => {
      if (typeof src !== 'string') return;
      const trimmed = src.trim();
      if (removedTokens.has(trimmed)) {
        matched = true;
        return;
      }
      for (const constants of constantSets) {
        const resolved = resolveConstantChain(trimmed, constants);
        if (resolved && removedTokens.has(resolved)) {
          matched = true;
          return;
        }
      }
    });
    return matched;
  };
  for (const asset of listAuthoredBundleAssets(bundle)) {
    if (!asset || typeof asset !== 'object') continue;
    const typed = asset as {
      type?: string;
      id?: string;
      node?: JsonUiNode;
      children?: JsonUiNode[];
    };
    const assetConstantSets = getScopedConstantSetsForAsset(scopes, fallbackConstantSets, asset);
    if (typed.type === 'viewScreen') {
      if (
        (typed.node && checkRef(typed.node, assetConstantSets)) ||
        (Array.isArray(typed.children) &&
          typed.children.some((ch) => checkRef(ch, assetConstantSets)))
      ) {
        return {
          bundle,
          error: localize(
            `图片 "${imageId}" 正在被页面控件引用，请先修改或移除对应图片控件`,
            `Image "${imageId}" is referenced by screen widgets; update or remove those image widgets first`,
          ),
        };
      }
    } else if (
      typed.type === 'viewTemplate' &&
      typed.node &&
      checkRef(typed.node, assetConstantSets)
    ) {
      return {
        bundle,
        error: localize(
          `图片 "${imageId}" 正在被组件模板 "${typed.id ?? ''}" 引用`,
          `Image "${imageId}" is referenced by component template "${typed.id ?? ''}"`,
        ),
      };
    }
  }
}

export function deleteImageAssetFromBundle(
  bundle: JsonUiPackageBundle,
  imageId: string,
): { bundle: JsonUiPackageBundle; error?: string } {
  const scopes = listManifestScopes(bundle);
  const removedTokens = new Set([`\${image.${imageId}}`]);
  const nextFiles = structuredClone(bundle.files);
  const nextBinary = { ...bundle.binaryAssets };
  // Exhaustive variants can make a base-only scope unreachable.
  const validation = listManifestValidationScopes({ files: nextFiles });
  const nextScopes = validation.exact ? validation.scopes : listManifestScopes({ files: nextFiles });
  const removedTargets: Array<{ dir: string; rawSrc: string; resolvedKey: string }> = [];
  const binaryKey = (path: string) => (normalizeAssetPath(path) ?? path).toLowerCase();
  const remainingResolvedKeys = new Set<string>();
  const emptyStandaloneFiles = new Set<string>();
  const emptyInlineRefs: Array<{ container: unknown[]; imgSet: JsonUiImageSetAsset }> = [];
  let ambiguousImageSet: string | undefined;
  for (const { dir, imgSet, filePath, inlineContainer } of collectEditableImageSets(nextFiles)) {
    const imgSetMatchingScopes = nextScopes.filter((scope) => scope.assets.includes(imgSet));
    const isOrphanImgSet = imgSetMatchingScopes.length === 0;
    const constantSetsByScope = (isOrphanImgSet ? scopes : imgSetMatchingScopes).map((scope) =>
      getPerScopeConstantSets([scope]),
    );

    const matchedItems = new Set<JsonUiImageEntry>();
    for (const item of imgSet.images) {
      if (typeof item.id !== 'string') continue;
      const rawId = item.id.trim();
      const { values: ids, unresolved } = resolveImageValuesAcrossScopes(rawId, constantSetsByScope);
      if (rawId !== imageId && !ids.has(imageId)) continue;
      if (ids.size === 1 && (isOrphanImgSet || !unresolved)) {
        // The asset panel passes the authored ID; widgets refer to the resolved ID.
        for (const id of ids) removedTokens.add(`\${image.${id}}`);
        matchedItems.add(item);
        continue;
      }
      if (isOrphanImgSet) {
        return {
          bundle,
          error: localize(
            `图片 "${imageId}" 在未登记图集 "${filePath ?? 'inline'}" 中通过跨变体多解常量 "${item.id}" 定义，无法唯一确定归属；请先在 root.json 登记该图集或改为字面量 ID 后再删除`,
            `Image "${imageId}" is defined via ambiguous cross-variant constant "${item.id}" in unregistered imageSet "${filePath ?? 'inline'}"; register the imageSet in root.json or use a literal ID before deleting`,
          ),
        };
      }
      // Keep shared definitions intact, but still allow independent matches to be deleted.
      ambiguousImageSet ??= filePath ?? 'inline';
    }

    if (matchedItems.size > 0) {
      imgSet.images = imgSet.images.filter((item) => !matchedItems.has(item));
      for (const target of matchedItems) {
        removedTargets.push({
          dir,
          rawSrc: target.src,
          resolvedKey: resolveImageBinaryKey(dir, target.src),
        });
      }
      if (imgSet.images.length === 0) {
        if (filePath) emptyStandaloneFiles.add(filePath);
        else if (inlineContainer) emptyInlineRefs.push({ container: inlineContainer, imgSet });
      }
    }
    for (const item of imgSet.images) {
      if (typeof item.src !== 'string') continue;
      for (const src of resolveImageValuesAcrossScopes(item.src, constantSetsByScope).values) {
        const resolved = resolveImageBinaryKey(dir, src);
        if (resolved) remainingResolvedKeys.add(binaryKey(resolved));
      }
    }
  }
  const blocked = checkImageDeletionReferences(bundle, scopes, imageId, removedTokens);
  if (blocked) return blocked;
  if (ambiguousImageSet && removedTargets.length === 0) {
    return {
      bundle,
      error: localize(
        `图集 "${ambiguousImageSet}" 中的图片 "${imageId}" 在不同变体中存在 ID 歧义或无法解析，请先拆分图集或使用独立的字面量 ID`,
        `Image "${imageId}" has an ambiguous or unresolved ID across variants in imageSet "${ambiguousImageSet}"; split the imageSet or use separate literal IDs first`,
      ),
    };
  }
  for (const emptyFile of emptyStandaloneFiles) {
    delete nextFiles[emptyFile];
    const normEmpty = normalizeAssetPath(emptyFile);
    const rootObj = nextFiles['root.json'] as
      | { assets?: unknown[]; variants?: Array<{ assets?: unknown[] }> }
      | undefined;
    const stripFileRef = (assets?: unknown[]) =>
      Array.isArray(assets)
        ? assets.filter(
            (entry) => !(typeof entry === 'string' && normalizeAssetPath(entry) === normEmpty),
          )
        : assets;
    if (rootObj) {
      if (Array.isArray(rootObj.assets)) rootObj.assets = stripFileRef(rootObj.assets);
      if (Array.isArray(rootObj.variants)) {
        for (const variant of rootObj.variants) {
          if (variant && Array.isArray(variant.assets)) {
            variant.assets = stripFileRef(variant.assets);
          }
        }
      }
    }
  }
  for (const { container, imgSet } of emptyInlineRefs) {
    const idx = container.indexOf(imgSet);
    if (idx >= 0) container.splice(idx, 1);
  }
  for (const { dir, rawSrc, resolvedKey } of removedTargets) {
    if (resolvedKey && !remainingResolvedKeys.has(binaryKey(resolvedKey))) {
      delete nextBinary[resolvedKey];
      if (!dir && rawSrc !== resolvedKey) {
        delete nextBinary[rawSrc];
      }
    }
  }

  return {
    bundle: {
      files: nextFiles,
      ...(Object.keys(nextBinary).length > 0 ? { binaryAssets: nextBinary } : {}),
    },
  };
}

export function deleteTemplateFromBundle(
  bundle: JsonUiPackageBundle,
  templateId: string,
  resolution?: CanvasResolution,
): { bundle: JsonUiPackageBundle; error?: string } {
  let target: ResolvedStudioAsset<JsonUiTemplateAsset> | undefined;
  try {
    target = resolveStudioAsset(bundle, 'viewTemplate', templateId, resolution);
  } catch (error) {
    return { bundle, error: error instanceof Error ? error.message : String(error) };
  }
  if (!target && !resolution) {
    const file = listTemplatesInBundle(bundle).find((template) => template.id === templateId);
    if (file) target = { asset: file.asset, location: { filePath: file.filePath } };
  }
  if (!target) return { bundle, error: `Template '${templateId}' not found` };

  const { counts, hasUnresolvedTemplateRef } = analyzeTemplateUsagesInBundle(bundle);
  if (hasUnresolvedTemplateRef) {
    return {
      bundle,
      error: `Cannot delete template '${templateId}' while a templateRef cannot be statically resolved across all variants.`,
    };
  }
  const authored = getStudioAssetAtLocation(bundle, target.location) as JsonUiTemplateAsset;
  const { ids, unresolved } = resolveManifestAssetIds(listManifestScopes(bundle), authored);
  if (unresolved) {
    return {
      bundle,
      error: `Cannot delete template '${templateId}': its authored ID cannot be statically resolved across all variants.`,
    };
  }
  ids.add(templateId);
  const usageCount = [...ids].reduce((total, id) => total + (counts.get(id) ?? 0), 0);
  if (usageCount > 0) {
    return {
      bundle,
      error: `Cannot delete template '${templateId}' while ${usageCount} instance(s) still reference it; delete or replace those templateRef nodes first.`,
    };
  }

  const next = replaceResolvedStudioAsset(bundle, target, undefined);
  if ('filePath' in target.location) {
    rewriteManifestFileRegistrations(next.files, target.location.filePath);
  }
  return { bundle: next };
}

// --- Component & Template (viewTemplate / templateRef / overrides) ---

function templateFiles(bundle: JsonUiPackageBundle) {
  const definitions: Array<{ filePath: string; asset: JsonUiTemplateAsset }> = [];
  for (const [filePath, raw] of Object.entries(bundle.files)) {
    if (
      !raw ||
      typeof raw !== 'object' ||
      (raw as { type?: string }).type !== 'viewTemplate' ||
      typeof (raw as { id?: string }).id !== 'string' ||
      !(raw as { node?: unknown }).node
    ) {
      continue;
    }
    definitions.push({ filePath, asset: raw as JsonUiTemplateAsset });
  }
  return definitions;
}

export function listTemplatesInBundle(bundle: JsonUiPackageBundle): StudioTemplateCatalogItem[] {
  const scope = templateLookupScope(bundle);
  const byId = new Map<string, JsonUiTemplateAsset>();
  const definitions = templateFiles(bundle);
  for (const { asset } of definitions) {
    const id = resolveTemplateString(asset.id, scope);
    if (!byId.has(id)) byId.set(id, asset);
  }
  const resolveNested = (id: string) => byId.get(resolveTemplateString(id, scope));
  return definitions.map(({ asset, filePath }) =>
    describeTemplateAsset(asset, filePath, resolveNested, scope),
  );
}

type TemplateResolver = (id: string) => JsonUiTemplateAsset | undefined;

type TemplateLookupScope = {
  constants?: Record<string, unknown>;
  resolution?: CanvasResolution;
};

function templateLookupScope(bundle: JsonUiPackageBundle, resolution?: CanvasResolution) {
  return {
    resolution,
    constants: resolution ? getStudioConstants(bundle, resolution) : listManifestScopes(bundle)[0].constants,
  };
}

function resolveTemplateString(value: string, scope?: TemplateLookupScope) {
  return typeof value === 'string' && value.includes('${')
    ? resolveStudioString(value, scope?.constants, scope?.resolution) ?? value
    : value;
}

export function findTemplateInCatalog(
  templates: readonly StudioTemplateCatalogItem[],
  reference: string | undefined,
) {
  if (!reference) return undefined;
  const id = resolveTemplateString(reference, templates[0]?.scope);
  return templates.find((item) => item.id === id);
}

function describeTemplateAsset(
  asset: JsonUiTemplateAsset,
  filePath: string,
  resolveNestedTemplate: TemplateResolver,
  scope?: TemplateLookupScope,
): StudioTemplateCatalogItem {
  return {
    filePath,
    id: resolveTemplateString(asset.id, scope),
    asset,
    descendants: describeTemplateTargets(asset, resolveNestedTemplate, scope),
    ...(scope && { scope }),
  };
}

/** The master catalog lists defaults. An instance instead exposes the actual slot contents
 * and inherited bindings before its own editable overrides are applied. */
export function listTemplateInstanceTargets(
  templates: readonly StudioTemplateCatalogItem[],
  instance: JsonUiNode,
): TemplateDescendantSlotInfo[] {
  const resolve = (id: string) => findTemplateInCatalog(templates, id)?.asset;
  const master = findTemplateInCatalog(templates, instance.templateId);
  return master ? describeTemplateTargets(master.asset, resolve, master.scope, instance) : [];
}

function describeTemplateTargets(
  asset: JsonUiTemplateAsset,
  resolve: TemplateResolver,
  scope?: TemplateLookupScope,
  instance?: JsonUiNode,
): TemplateDescendantSlotInfo[] {
  const targets: TemplateDescendantSlotInfo[] = [];
  const visiting = new Set<string>();
  const overrides = new Map<string, Partial<JsonUiNode>>();

  function visitTemplate(
    master: JsonUiTemplateAsset,
    ref: JsonUiNode | undefined,
    prefix: string | undefined,
    enclosingSlot?: string,
  ): JsonUiNode | undefined {
    if (!isPropertyMap(master.node)) return undefined;
    const nested = visiting.size > 0;
    visiting.add(master.id);
    const root = instance && ref
      ? materializeTemplate(master, ref, resolve, {
          editableOverrides: nested ? undefined : overrides, scope, lookupOnly: true,
        })
      : expandTemplateSlots(master, ref);
    const nestedTemplateId = root.nestedTemplateId ?? (nested ? master.id : undefined);

    function visit(branch: TemplateBranch, path: string | undefined, inheritedSlot?: string): JsonUiNode {
      const { node } = branch;
      const defaultSlotId = branch.defaultSlotId ?? inheritedSlot;
      if (node.type === 'templateRef' && node.templateId) {
        const inner = resolve(node.templateId);
        if (inner && !visiting.has(inner.id)) {
          const resolved = visitTemplate(inner, node, path, defaultSlotId);
          // An unnamed ancestor prevents addressing this ref. Show the
          // expanded content in the parent's defaults without a writable path.
          return resolved && (path === undefined || inner.node?.type === 'slot') ? resolved : node;
        }
      }
      const index = targets.length;
      const children = branch.children.map((child) => {
        const id = templateChildId(child, scope);
        // Unnamed parents cannot be targeted, but their slots still expand.
        const childPath = id && path !== undefined ? (path ? `${path}/${id}` : id) : undefined;
        return visit(child, childPath, defaultSlotId);
      });
      let defaultNode = nodeWithTemplateChildren(node, children);
      if (path !== undefined && (path || instance)) {
        const id = branch === root ? ref?.id ?? master.id : templateChildId(branch, scope)!;
        if (branch === root && ref && !instance) {
          // The master catalog also retains the authored child paths as aliases.
          if (node.type === 'slot') {
            defaultNode = children.length === 1 ? children[0] : { ...defaultNode, type: 'container' };
          }
          defaultNode = {
            ...defaultNode, id,
            bindings: { ...node.bindings, ...defaultNode.bindings, ...ref.bindings },
          };
        }
        const relativePath = path || '.';
        const override = overrides.get(relativePath);
        // Ordinary nested refs remain linked on detach. Keep their effective
        // defaults for the inspector, including inherited bindings.
        const linked = branch === root && nested && master.node.type !== 'slot';
        targets.splice(index, 0, {
          relativePath,
          id,
          type: linked ? 'templateRef' : resolveTemplateString(defaultNode.type, scope),
          defaultNode,
          ...(override ? { override } : {}),
          ...(nestedTemplateId ? { fromNestedTemplate: true, nestedTemplateId } : {}),
          ...(defaultSlotId ? { defaultSlotId } : {}),
        });
      }
      return defaultNode;
    }

    const result = visit(root, prefix, enclosingSlot);
    visiting.delete(master.id);
    return result;
  }

  visitTemplate(asset, instance, '');
  return targets;
}

export function listAuthoredTemplatesInBundle(bundle: JsonUiPackageBundle): JsonUiTemplateAsset[] {
  return listAuthoredBundleAssets(bundle).filter((asset): asset is JsonUiTemplateAsset => {
    const template = asset as Partial<JsonUiTemplateAsset> | undefined;
    return template?.type === 'viewTemplate' && typeof template.id === 'string' && !!template.node;
  });
}

export function listActiveTemplatesInBundle(
  bundle: JsonUiPackageBundle,
  resolution: CanvasResolution,
) {
  const resolved = listResolvedStudioAssets(bundle, 'viewTemplate', resolution).filter(
    ({ asset }) => asset.node,
  );
  const byId = new Map<string, JsonUiTemplateAsset>();
  for (const { asset } of resolved) {
    if (!byId.has(asset.id)) byId.set(asset.id, asset);
  }
  const scope = templateLookupScope(bundle, resolution);
  const resolveNested = (id: string) => byId.get(resolveTemplateString(id, scope));
  return resolved.map(({ asset, location }) =>
    describeTemplateAsset(
      asset,
      'filePath' in location ? location.filePath : 'root.json',
      resolveNested,
      scope,
    ),
  );
}

type TemplateInstance = {
  overrides: ReadonlyMap<string, Record<string, unknown>>;
  slots?: Record<string, unknown>;
};

function isPropertyMap(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeTemplateOverridePath(path: string): string {
  return path.split('/').filter(Boolean).join('/') || '.';
}

function mergeTemplateProperties(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
  constants: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return {
    ...base,
    ...Object.fromEntries(
      Object.entries(override).map(([key, value]) => {
        const prior = Object.hasOwn(base, key)
          ? resolveStudioConstant(base[key], constants)
          : undefined;
        const next = resolveStudioConstant(value, constants);
        return [
          key,
          isPropertyMap(prior) && isPropertyMap(next)
            ? mergeTemplateProperties(prior, next, constants)
            : next,
        ];
      }),
    ),
  };
}

export function visitExpandedScreenNodes(
  screen: JsonUiScreenAsset,
  templateRoots: (id: string) => readonly JsonUiNode[] | undefined,
  visit: (node: JsonUiNode, path: string) => void,
  constants?: Record<string, unknown>,
  visitTemplateRef?: (node: JsonUiNode, path: string, resolvedId: string | undefined) => void,
  resolution?: CanvasResolution,
): void {
  const expanding = new Set<string>();

  function walk(node: JsonUiNode, path: string, instance?: TemplateInstance, relativePath = '.') {
    const override = instance?.overrides.get(relativePath);
    const effective = override
      ? (mergeTemplateProperties(node, override, constants) as JsonUiNode)
      : node;
    if (effective.type === 'templateRef') {
      const reference = effective.templateId ?? effective.template_id;
      const id =
        typeof reference === 'string'
          ? resolveStudioString(reference, constants, resolution)
          : undefined;
      visitTemplateRef?.(effective, path, id);
      if (!id || expanding.has(id)) return;
      const templates = templateRoots(id);
      if (!templates?.length) return;
      const overrides = new Map<string, Record<string, unknown>>();
      // Each instance applies its overrides to the master's authored tree before expanding nested refs.
      const overrideMap = resolveStudioConstant(effective.overrides, constants);
      for (const [key, rawProps] of Object.entries(isPropertyMap(overrideMap) ? overrideMap : {})) {
        const props = resolveStudioConstant(rawProps, constants);
        if (key.startsWith('/') || !isPropertyMap(props)) continue;
        const target = normalizeTemplateOverridePath(key);
        const prior = overrides.get(target);
        overrides.set(target, prior ? mergeTemplateProperties(prior, props, constants) : props);
      }
      expanding.add(id);
      const slots = resolveStudioConstant(effective.slots, constants);
      for (const template of templates) {
        walk({ ...template, id: effective.id }, path, {
          overrides,
          slots: isPropertyMap(slots) ? slots : undefined,
        });
      }
      expanding.delete(id);
      return;
    }

    visit(effective, path);
    function walkChild(child: JsonUiNode, childInstance: TemplateInstance | undefined) {
      const id = (child.id && resolveStudioString(child.id, constants, resolution)) || 'unnamed';
      walk(
        child,
        `${path}/${id}`,
        childInstance,
        relativePath === '.' ? id : `${relativePath}/${id}`,
      );
    }
    const children = resolveStudioConstant(effective.children, constants);
    for (const rawChild of Array.isArray(children) ? children : []) {
      const child = resolveStudioConstant(rawChild, constants) as JsonUiNode;
      if (!isPropertyMap(child)) continue;
      if (instance && child.type === 'slot') {
        const slotId = child.id && resolveStudioString(child.id, constants, resolution);
        const content = resolveStudioConstant(
          (slotId && instance.slots?.[slotId]) ?? child.children,
          constants,
        );
        for (const rawSupplied of Array.isArray(content) ? content : []) {
          const supplied = resolveStudioConstant(rawSupplied, constants);
          if (isPropertyMap(supplied)) {
            walkChild(supplied as JsonUiNode, { overrides: instance.overrides });
          }
        }
      } else {
        walkChild(child, instance);
      }
    }
  }

  const root = screen.node
    ? {
        ...screen,
        ...screen.node,
        id: screen.id,
        layout: screen.node.layout ?? screen.layout,
        children: screen.node.children ?? screen.children,
        commonProps: {
          ...(isPropertyMap(screen.commonProps) ? screen.commonProps : undefined),
          ...screen.node.commonProps,
        },
      }
    : screen;
  walk(root as JsonUiNode, `/${screen.id}`);
}

function findExpandedNodeInBundle(
  bundle: JsonUiPackageBundle,
  path: string,
  resolution: CanvasResolution,
  constants: Record<string, unknown> | undefined,
): JsonUiNode | undefined {
  const screenId = path.split('/')[1];
  const screen = resolveStudioAsset(bundle, 'viewScreen', screenId, resolution, {
    omitAmbiguous: true,
  })?.asset;
  if (!screen) return undefined;

  let found: JsonUiNode | undefined;
  visitExpandedScreenNodes(
    screen,
    (id) => {
      const template = resolveStudioAsset(bundle, 'viewTemplate', id, resolution, {
        omitAmbiguous: true,
      })?.asset;
      return template?.node ? [template.node] : undefined;
    },
    (node, nodePath) => {
      if (nodePath === path) found = node;
    },
    constants,
    undefined,
    resolution,
  );
  return found;
}

/**
 * Extract a non-root node into a reusable `viewTemplate` asset (`templates/<templateId>.json`),
 * stripping `id` from `viewTemplate.node` per parser spec and replacing the original node with
 * a `templateRef` instance.
 */
export function extractTemplateFromNode(
  bundle: JsonUiPackageBundle,
  nodePath: string,
  requestedTemplateId?: string,
  resolution?: CanvasResolution,
): { bundle: JsonUiPackageBundle; templateId: string | null; liftedActionCount?: number } {
  const segments = nodePath.split('/').filter(Boolean);
  if (segments.length < 2) {
    return { bundle, templateId: null, liftedActionCount: 0 };
  }

  const draft = createResolvedScreenDraft(bundle, segments[0], resolution, !resolution);
  if (!draft) return { bundle, templateId: null, liftedActionCount: 0 };
  const targetNode = findNodeInBundle(draft.bundle, nodePath);
  if (!targetNode || targetNode.type === 'templateRef' || targetNode.type === 'slot') {
    return { bundle, templateId: null, liftedActionCount: 0 };
  }

  const existingTemplates = new Set(listAuthoredTemplatesInBundle(bundle).map((t) => t.id));
  const cleanBase =
    (requestedTemplateId || `${targetNode.id || 'component'}_tpl`).replace(/[^a-zA-Z0-9_]/g, '_') ||
    'component_tpl';
  let templateId = cleanBase;
  let suffix = 2;
  // A new master needs an unused ID even in variants that are inactive on this canvas.
  while (
    resolveStudioAsset(bundle, 'viewTemplate', templateId, resolution) ||
    existingTemplates.has(templateId) ||
    Object.hasOwn(bundle.files, `templates/${templateId}.json`)
  ) {
    templateId = `${cleanBase}_${suffix++}`;
  }

  const templateRootNode = structuredClone(targetNode);
  const instanceId = targetNode.id || templateId;
  // Critical Brookesia parser rule: viewTemplate.node MUST NOT contain field 'id'
  delete templateRootNode.id;

  // Critical Brookesia validator rule (validator.cpp:742-774):
  // `validate_document` enforces global action uniqueness across BOTH `document.screens`
  // (after templateRef expansion) AND `document.templates`. Keeping any static `events[].action`
  // inside `viewTemplate.node` guarantees a duplicate-action collision with its own instance.
  // Also lift instance-specific `bindings` into `overrides` so new instances start cleanly
  // ready to bind their own devices while the original instance keeps its exact bindings & actions.
  const liftedInstanceOverrides: Record<string, Record<string, unknown>> = {};
  let liftedActionCount = 0;

  const stripInstanceScopedFields = (cur: JsonUiNode, relParts: string[], addressable: boolean) => {
    const relKey = relParts.length === 0 ? '.' : relParts.join('/');
    const stripEventsList = (events: JsonUiEventBinding[], overrideKey: string | null) => {
      const hasStaticAction = events.some(
        (ev) => ev && typeof ev.action === 'string' && ev.action.trim().length > 0,
      );
      if (!hasStaticAction) return events;
      if (overrideKey) {
        liftedInstanceOverrides[overrideKey] = {
          ...liftedInstanceOverrides[overrideKey],
          events: structuredClone(events),
        };
      }
      liftedActionCount += events.filter(
        (ev) => ev && typeof ev.action === 'string' && ev.action.trim().length > 0,
      ).length;
      return events
        .map((ev) => {
          if (!ev) return null;
          const copy = { ...ev };
          delete copy.action;
          return Array.isArray(copy.effects) && copy.effects.length > 0 ? copy : null;
        })
        .filter((ev): ev is NonNullable<typeof ev> => Boolean(ev));
    };

    if (Array.isArray(cur.events) && cur.events.length > 0) {
      const cleanedEvents = stripEventsList(cur.events, addressable ? relKey : null);
      if (cleanedEvents.length > 0) {
        cur.events = cleanedEvents;
      } else {
        delete cur.events;
      }
    }
    if (cur.overrides && typeof cur.overrides === 'object') {
      for (const ovRaw of Object.values(cur.overrides)) {
        if (!ovRaw || typeof ovRaw !== 'object') continue;
        const ovObj = ovRaw as Record<string, unknown>;
        if (Array.isArray(ovObj.events) && ovObj.events.length > 0) {
          const cleaned = stripEventsList(ovObj.events as JsonUiEventBinding[], null);
          if (cleaned.length > 0) ovObj.events = cleaned;
          else delete ovObj.events;
        }
      }
    }
    if (
      addressable &&
      cur.bindings &&
      typeof cur.bindings === 'object' &&
      Object.keys(cur.bindings).length > 0
    ) {
      liftedInstanceOverrides[relKey] = {
        ...liftedInstanceOverrides[relKey],
        bindings: structuredClone(cur.bindings),
      };
      delete cur.bindings;
    }
    if (Array.isArray(cur.children)) {
      for (const ch of cur.children) {
        if (ch.id) {
          stripInstanceScopedFields(ch, [...relParts, ch.id], addressable);
        } else {
          // Still strip static actions inside unnamed descendants so viewTemplate never violates global uniqueness
          stripInstanceScopedFields(ch, relParts, false);
        }
      }
    }
  };

  stripInstanceScopedFields(templateRootNode, [], true);

  const templateFilePath = `templates/${templateId}.json`;
  const replacedBundle = updateNodeInBundle(draft.bundle, nodePath, () => ({
    type: 'templateRef',
    id: instanceId,
    templateId,
    ...(Object.keys(liftedInstanceOverrides).length > 0
      ? { overrides: liftedInstanceOverrides }
      : {}),
  }));

  const nextFiles = structuredClone(replacedBundle.files);
  nextFiles[templateFilePath] = {
    type: 'viewTemplate',
    id: templateId,
    node: templateRootNode,
  } satisfies JsonUiTemplateAsset;
  const scopes = !draft.needsRegistration
    ? new Set(
        listManifestAssets(bundle)
          .filter(({ location }) => sameAssetDefinition(location, draft.location))
          .map(({ location }) => location.variantIndex),
      )
    : new Set([undefined]);
  for (const scope of scopes.has(undefined) ? [undefined] : scopes) {
    ensureRootAssetRegistered(nextFiles, templateFilePath, true, scope);
  }

  const nextBundle = withBinaryAssets(nextFiles, bundle);
  return {
    bundle: draft.commit(nextBundle),
    templateId,
    liftedActionCount,
  };
}

export function instantiateTemplateInBundle(
  bundle: JsonUiPackageBundle,
  templateId: string,
  parentPath: string,
  opts: {
    id?: string;
    inFlexParent?: boolean;
    inGridParent?: boolean;
    x?: number;
    y?: number;
    insertIndex?: number;
    template?: JsonUiTemplateAsset;
  } = {},
): { bundle: JsonUiPackageBundle; newPath: string | null } {
  const tpl =
    opts.template ?? listTemplatesInBundle(bundle).find((t) => t.id === templateId)?.asset;
  if (!tpl) {
    return { bundle, newPath: null };
  }

  return insertNodeIntoBundle(
    bundle,
    parentPath,
    (uniqueId) => {
      // Only write instance-local positioning (`mode`, plus `x`/`y` for absolute parents) so
      // `width` & `height` stay inherited from the master `viewTemplate` and update together.
      const placementOverride: JsonUiNode['placement'] =
        opts.inFlexParent || opts.inGridParent
          ? {
              mode: 'flow',
            }
          : {
              mode: 'absolute',
              x: `${Math.round(opts.x ?? 32)}dp`,
              y: `${Math.round(opts.y ?? 32)}dp`,
            };
      return {
        type: 'templateRef',
        id: uniqueId,
        templateId,
        overrides: {
          '.': {
            placement: placementOverride,
          },
        },
      };
    },
    opts.insertIndex,
    opts.id,
  );
}

export interface TemplateMasterPatch {
  style?: Partial<JsonUiStyle>;
  layout?: Partial<NonNullable<JsonUiNode['layout']>>;
  placement?: Partial<NonNullable<JsonUiNode['placement']>>;
}

/**
 * Directly patch the master `viewTemplate` source node (or a descendant at `relPath`) across
 * style, layout (`gap`, `flexFlow`, `mainAlign`, `crossAlign`), and placement (`width`, `height`),
 * updating all instances across all screens simultaneously while preserving each instance's
 * own overrides (text, device bindings, events, and coordinates).
 */
export function patchTemplateMasterInBundle(
  bundle: JsonUiPackageBundle,
  templateId: string,
  relPath: string,
  patch: TemplateMasterPatch,
  activeTemplate?: ResolvedStudioAsset<JsonUiTemplateAsset>,
): { bundle: JsonUiPackageBundle; instanceCount: number } {
  const legacyTemplate = activeTemplate
    ? undefined
    : listTemplatesInBundle(bundle).find((t) => t.id === templateId);
  const tplEntry =
    activeTemplate ??
    (legacyTemplate && {
      asset: legacyTemplate.asset,
      location: { filePath: legacyTemplate.filePath },
    });
  if (!tplEntry) {
    return { bundle, instanceCount: 0 };
  }

  const nextTplAsset = structuredClone(tplEntry.asset);
  const prevRootWidth = nextTplAsset.node.placement?.width;
  const prevRootHeight = nextTplAsset.node.placement?.height;

  const applyRecordPatch = (
    base: Record<string, unknown> | undefined,
    delta: Record<string, unknown>,
    field: string,
  ): Record<string, unknown> => {
    const out = mergeObjectPatch(base, {}, field);
    assertObjectPatchable(delta, field);
    for (const [k, v] of Object.entries(delta)) {
      if (v === undefined || v === '') {
        delete out[k];
      } else {
        out[k] = v;
      }
    }
    return out;
  };

  const applyTargetPatch = (target: JsonUiNode) => {
    if (patch.style) {
      target.style = patchStyleObject(target.style, patch.style);
    }
    if (patch.layout) {
      const nextLayout = applyRecordPatch(
        target.layout as Record<string, unknown> | undefined,
        patch.layout as Record<string, unknown>,
        'layout',
      );
      const hasFlexProps =
        patch.layout.gap !== undefined ||
        patch.layout.mainAlign !== undefined ||
        patch.layout.crossAlign !== undefined ||
        patch.layout.flexFlow !== undefined;
      if (hasFlexProps && (!nextLayout.type || nextLayout.type === 'none')) {
        nextLayout.type = 'flex';
      }
      target.layout = nextLayout as JsonUiNode['layout'];
    }
    if (patch.placement) {
      target.placement = applyRecordPatch(
        target.placement as Record<string, unknown> | undefined,
        patch.placement as Record<string, unknown>,
        'placement',
      ) as JsonUiNode['placement'];
    }
  };

  const isRootTarget = relPath === '.' || relPath === '';
  if (isRootTarget) {
    applyTargetPatch(nextTplAsset.node);
    delete nextTplAsset.node.id;
  } else {
    const parts = relPath.split('/').filter(Boolean);
    let cursor: JsonUiNode | undefined = nextTplAsset.node;
    for (const part of parts) {
      cursor = cursor?.children?.find((c) => c.id === part);
    }
    if (!cursor) {
      return { bundle, instanceCount: 0 };
    }
    applyTargetPatch(cursor);
  }

  let nextBundle = replaceResolvedStudioAsset(bundle, tplEntry, nextTplAsset);

  // When master root width/height changes, strip stale identical width/height copies from
  // existing instances' overrides['.'].placement so all instances inherit the new master size.
  if (
    isRootTarget &&
    patch.placement &&
    (patch.placement.width !== undefined || patch.placement.height !== undefined)
  ) {
    const cleanInstances = (
      node: JsonUiNode,
      usesMaster: (reference: string) => boolean,
    ): boolean => {
      let changed = false;
      if (node.type === 'templateRef' && node.templateId && node.overrides) {
        const rootOv = node.overrides['.'] as Record<string, unknown> | undefined;
        const plOv = rootOv?.placement as Record<string, unknown> | undefined;
        const staleWidth =
          plOv?.width !== undefined &&
          patch.placement?.width !== undefined &&
          plOv.width === prevRootWidth;
        const staleHeight =
          plOv?.height !== undefined &&
          patch.placement?.height !== undefined &&
          plOv.height === prevRootHeight;
        if (plOv && (staleWidth || staleHeight) && usesMaster(node.templateId)) {
          if (staleWidth) delete plOv.width;
          if (staleHeight) delete plOv.height;
          changed = true;
        }
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) {
          if (cleanInstances(child, usesMaster)) changed = true;
        }
      }
      for (const slot of Object.values(node.slots ?? {})) {
        if (!Array.isArray(slot)) continue;
        for (const child of slot) {
          if (cleanInstances(child, usesMaster)) changed = true;
        }
      }
      return changed;
    };
    const manifestScopes = activeTemplate ? listManifestScopes(bundle) : undefined;
    const screens = activeTemplate
      ? listManifestAssets(bundle).flatMap(({ asset, location }) =>
          (asset as Partial<JsonUiScreenAsset>).type === 'viewScreen'
            ? [{ asset: asset as JsonUiScreenAsset, location }]
            : [],
        )
      : listScreensInBundle(bundle).map(({ filePath, screen }) => ({
          asset: screen,
          location: { filePath },
        }));
    const visitedFiles = new Set<string>();
    for (const screenEntry of screens) {
      const { location } = screenEntry;
      if ('filePath' in location) {
        if (visitedFiles.has(location.filePath)) continue;
        visitedFiles.add(location.filePath);
      }
      const scopes = manifestScopes && scopesForAsset(manifestScopes, location);
      // A shared instance can drop its override only if every load scope uses this master.
      const usesMaster = (reference: string) => {
        if (!scopes) return reference === templateId;
        return (
          scopes.length > 0 &&
          scopes.every((scope) => {
            const definitions = listScopedTemplateDefinitions(scope, reference);
            return (
              definitions.length > 0 &&
              definitions.every(({ location }) => sameAssetDefinition(location, tplEntry.location))
            );
          })
        );
      };
      const screen = structuredClone(screenEntry.asset);
      const rootNode = screen.node ?? (screen as unknown as JsonUiNode);
      if (cleanInstances(rootNode, usesMaster)) {
        nextBundle = replaceResolvedStudioAsset(nextBundle, screenEntry, screen);
      }
    }
  }

  const instanceCount = countTemplateUsagesInBundle(nextBundle).get(templateId) ?? 0;
  return { bundle: nextBundle, instanceCount };
}

export function patchTemplateMasterStyleInBundle(
  bundle: JsonUiPackageBundle,
  templateId: string,
  relPath: string,
  stylePatch: Partial<JsonUiStyle>,
): { bundle: JsonUiPackageBundle; instanceCount: number } {
  return patchTemplateMasterInBundle(bundle, templateId, relPath, { style: stylePatch });
}

/**
 * Wrap a dynamic numeric `label` into a horizontal Flex row (`[valueLabel, unitLabel]`) so a
 * static unit like `%` or `°C` renders right beside the bound number identically on ESP32 firmware
 * without requiring custom string-formatting code.
 */
/**
 * Extract prefix/suffix around the first numeric value inside an existing label text
 * (e.g. "当前亮度 50%" -> { prefix: "当前亮度 ", suffix: "%" }, "24.5°C" -> { prefix: "", suffix: "°C" })
 * so binding a label to a numeric variable preserves its human meaning automatically.
 */
export function extractNumericLabelFormat(
  text?: string,
): { prefix: string; suffix: string } | null {
  if (!text) return null;
  const match = /^(.*?)(-?\d+(?:\.\d+)?)(.*)$/.exec(text);
  if (!match) return null;
  const prefix = match[1] ?? '';
  const suffix = match[3] ?? '';
  if (!prefix && !suffix) return null;
  return { prefix, suffix };
}

export function wrapLabelWithUnitSiblingInBundle(
  bundle: JsonUiPackageBundle,
  labelPath: string,
  unitText: string,
): { bundle: JsonUiPackageBundle; groupPath: string | null; valueLabelPath: string | null } {
  const cleanUnit = unitText.trim();
  const segs = labelPath.split('/').filter(Boolean);
  if (!cleanUnit || segs.length < 2) {
    return { bundle, groupPath: null, valueLabelPath: null };
  }
  const parentPath = `/${segs.slice(0, -1).join('/')}`;
  const labelId = segs[segs.length - 1];
  let groupPath: string | null = null;
  let valueLabelPath: string | null = null;

  const nextBundle = updateNodeInBundle(bundle, parentPath, (parentNode) => {
    const children = Array.isArray(parentNode.children) ? [...parentNode.children] : [];
    const idx = children.findIndex((c) => c.id === labelId);
    if (idx < 0 || children[idx].type !== 'label') return parentNode;

    const origLabel = structuredClone(children[idx]);
    // Strip matching trailing unit from origLabel.labelProps.text so wrapping "50%" with "%" never renders "50%%"
    if (origLabel.labelProps?.text) {
      const rawText = origLabel.labelProps.text;
      if (unitText && rawText.endsWith(unitText)) {
        origLabel.labelProps.text = rawText.slice(0, rawText.length - unitText.length);
      } else if (rawText.endsWith(cleanUnit)) {
        origLabel.labelProps.text = rawText.slice(0, rawText.length - cleanUnit.length).trimEnd();
      }
    }
    const groupId = generateUniqueChildId(parentNode, `${labelId}_row`);
    const unitId = `${labelId}_unit`;
    const rowPlacement = origLabel.placement
      ? structuredClone(origLabel.placement)
      : { mode: 'flow' as const, width: 'wrap' as const, height: 'wrap' as const };
    origLabel.placement = { mode: 'flow', width: 'wrap', height: 'wrap' };

    const unitLabel: JsonUiNode = {
      type: 'label',
      id: unitId,
      labelProps: { text: cleanUnit },
      style: {
        font: origLabel.style?.font ?? '${font.zh_CN}',
        fontSize: origLabel.style?.fontSize ?? 16,
        textColor: origLabel.style?.textColor ?? '${constant.colors.textPrimary}',
      },
      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
    };

    const rowContainer: JsonUiNode = {
      type: 'container',
      id: groupId,
      style: { padding: '0dp' },
      layout: {
        type: 'flex',
        flexFlow: 'row',
        mainAlign: 'start',
        crossAlign: 'center',
        gap: '2dp',
      },
      placement: rowPlacement,
      children: [origLabel, unitLabel],
    };

    children[idx] = rowContainer;
    groupPath = `${parentPath}/${groupId}`;
    valueLabelPath = `${groupPath}/${labelId}`;
    return { ...parentNode, children };
  });

  return { bundle: nextBundle, groupPath, valueLabelPath };
}

class AmbiguousTemplateError extends Error {}

// Editing a canonical path must also replace any older slot-prefixed spelling.
// Keep unrelated overrides (including unresolved constant references) untouched.
function resolveOverrideTargets(
  bundle: JsonUiPackageBundle,
  instancePath: string,
  instance: JsonUiNode,
  path: string,
  resolution?: CanvasResolution,
) {
  const keys = Object.keys(instance.overrides ?? {}).filter((key) => !key.startsWith('/'));
  const normalized = normalizeTemplateOverridePath(path);
  const lookup = (master: JsonUiTemplateAsset, scope: TemplateLookupScope, resolve: TemplateResolver) => {
    const root = materializeTemplate(
      master, { ...instance, overrides: undefined }, resolve, { scope, lookupOnly: true },
    );
    const locate = (key: string) => findTemplateTarget(root, templatePathParts(key), scope);
    const target = locate(path);
    return { target, locate, scope, nested: !!root.nestedTemplateId };
  };

  // Without a canvas, one authored override must work in every variant
  // loading this screen. Never choose the first same-ID master arbitrarily.
  const candidates: ReturnType<typeof lookup>[] = [];
  const ref = instance.templateId;
  if (ref && !resolution) {
    const screenId = instancePath.split('/').filter(Boolean)[0];
    // A projected inline screen is a copy. Match its resolved ID instead
    // of relying on object identity between the draft and the manifest.
    const scopes = listAssetLoadScopes(bundle);
    const matching = scopes.filter(({ assets, constants }) => assets.some((asset) =>
      isPropertyMap(asset) && asset.type === 'viewScreen' && typeof asset.id === 'string' &&
      resolveStudioString(asset.id, constants) === screenId,
    ));
    const definitions = editableTemplateDefinitions(bundle, matching.length ? matching : scopes, ref);
    for (const definition of definitions) {
      // A shared file can resolve different node IDs or types in each scope.
      for (const scope of definition.scopes) {
        const resolve: TemplateResolver = (id) => templateForScreenScopes(bundle, [scope], id)?.asset;
        candidates.push(lookup(definition.asset, scope, resolve));
      }
    }
  } else if (ref && resolution) {
    const scope = templateLookupScope(bundle, resolution);
    const resolve = activeTemplateResolver(bundle, scope);
    const master = resolve(ref);
    if (master) candidates.push(lookup(master, scope, resolve));
  }
  // A reset can still remove a stale literal key. Never conflate two paths
  // that happen to stop at the same nested templateRef.
  const matches = keys.filter((key) => {
    if (normalizeTemplateOverridePath(key) === normalized) return true;
    return candidates.length > 0 && candidates.every(({ target, locate }) => {
      if (!target || target.remaining.length) return false;
      const other = locate(key);
      return other?.branch === target.branch && !other.remaining.length;
    });
  });
  return { candidates, matches };
}

export function updateTemplateOverrideInBundle(
  bundle: JsonUiPackageBundle,
  instancePath: string,
  relativeTargetPath: string,
  patch: Record<string, unknown>,
  resolution?: CanvasResolution,
): JsonUiPackageBundle {
  const screenId = instancePath.split('/').filter(Boolean)[0];
  const draft = screenDraftForEdit(bundle, screenId, resolution);
  const edited = updateTemplateOverrideOnScreen(
    draft.bundle, instancePath, relativeTargetPath, patch, resolution,
  );
  return draft.commit(edited);
}

/** Edit a screen already projected by createResolvedScreenDraft without opening
 * a second draft from the original inline asset and losing earlier batch edits. */
export function updateTemplateOverrideOnScreen(
  bundle: JsonUiPackageBundle,
  instancePath: string,
  relativeTargetPath: string,
  rawPatch: Record<string, unknown>,
  resolution?: CanvasResolution,
): JsonUiPackageBundle {
  let found = false;
  const edited = updateNodeInBundle(bundle, instancePath, (node) => {
    if (node.type !== 'templateRef') throw new Error(`"${instancePath}" is not a templateRef instance.`);
    found = true;
    assertObjectPatchable(node.overrides, 'overrides');
    assertTemplateOverride(relativeTargetPath, rawPatch);
    if (relativeTargetPath.startsWith('/')) throw new Error('Template override paths must be relative.');
    const { candidates, matches } = resolveOverrideTargets(
      bundle, instancePath, node, relativeTargetPath, resolution,
    );
    const relativePath = candidates[0]?.target?.path;
    if (!relativePath) {
      throw new Error(`Template override target "${relativeTargetPath}" was not found in "${node.templateId}".`);
    }
    const patch = canonicalizeNodePatchAliases(rawPatch);
    if (FORBIDDEN_PROTO_KEYS.has(relativePath)) throw new Error(`Forbidden override path "${relativePath}".`);
    for (const { target, scope, nested } of candidates) {
      if (!target) {
        throw new Error(`Template override target "${relativeTargetPath}" is missing in another variant.`);
      }
      const widget = target.branch.node;
      const type = resolveTemplateString(widget.type, scope);
      if (nested || type === 'templateRef') {
        throw new Error(
          `Cannot override "${relativeTargetPath}" through a nested template. Edit its master or detach the instance first.`,
        );
      }
      if (target.path !== relativePath) {
        throw new Error(`Template override "${relativeTargetPath}" resolves to different paths across variants.`);
      }
      const incompatible = getIncompatibleOverrideField(patch, type);
      if (incompatible) {
        throw new Error(`Template target "${relativePath}" (${type}) does not support '${incompatible}'.`);
      }
      assertObjectPatchPreservesReferences(widget, patch);
    }
    const prevOverrides = structuredClone(node.overrides ?? {});
    const existingTarget: Record<string, unknown> = {};
    for (const path of matches) {
      assertObjectPatchable(prevOverrides[path], `overrides.${path}`);
      assertTemplateOverride(path, prevOverrides[path]);
      const override = canonicalizeNodePatchAliases(prevOverrides[path]);
      assertObjectPatchPreservesReferences(override, patch);
      assertObjectPatchPreservesReferences(existingTarget, override);
      safeApplyMerge(existingTarget, override, `overrides.${path}`);
      delete prevOverrides[path];
    }
    if (resolution && node.templateId && bundle.files['root.json'] && Object.values(patch).some(isPropertyMap)) {
      const screenId = instancePath.split('/').filter(Boolean)[0];
      const screen = resolveStudioAsset(bundle, 'viewScreen', screenId, resolution, {
        omitAmbiguous: true,
      });
      const authored = screen && getStudioAssetAtLocation(bundle, screen.location);
      for (const scope of listAssetLoadScopes(bundle, authored)) {
        for (const { asset } of listScopedTemplateDefinitions(scope, node.templateId)) {
          const scoped = findTemplateWiringNode(asset.node, node, relativePath, scope.constants);
          if (scoped) assertObjectPatchPreservesReferences(scoped, patch);
        }
      }
    }
    const deepMergeObject = (
      target: Record<string, unknown>,
      src: Record<string, unknown>,
    ): Record<string, unknown> => {
      const out: Record<string, unknown> = { ...target };
      for (const [k, v] of Object.entries(src)) {
        if (FORBIDDEN_PROTO_KEYS.has(k)) {
          throw new Error(`Forbidden property key "${k}" in template override.`);
        }
        // Treat `bindings` as a replacement map so clearing/removing keys deletes them instead of keeping stale entries
        if (k === 'bindings') {
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            const cleaned: Record<string, string> = {};
            for (const [bk, bv] of Object.entries(v as Record<string, unknown>)) {
              if (FORBIDDEN_PROTO_KEYS.has(bk)) {
                throw new Error(`Forbidden binding key "${bk}" in template override.`);
              }
              if (typeof bv === 'string' && bv.trim().length > 0) {
                cleaned[bk] = bv.trim();
              }
            }
            if (Object.keys(cleaned).length > 0) {
              out[k] = cleaned;
            } else {
              delete out[k];
            }
          } else {
            delete out[k];
          }
          continue;
        }
        if (k === 'style' && v && typeof v === 'object' && !Array.isArray(v)) {
          out[k] = patchStyleObject(
            Object.prototype.hasOwnProperty.call(out, k) &&
              out[k] &&
              typeof out[k] === 'object' &&
              !Array.isArray(out[k])
              ? (out[k] as JsonUiStyle)
              : undefined,
            v as Partial<JsonUiStyle>,
          );
          continue;
        }
        if (
          v &&
          typeof v === 'object' &&
          !Array.isArray(v) &&
          Object.prototype.hasOwnProperty.call(out, k) &&
          out[k] &&
          typeof out[k] === 'object' &&
          !Array.isArray(out[k])
        ) {
          out[k] = deepMergeObject(out[k] as Record<string, unknown>, v as Record<string, unknown>);
        } else {
          out[k] = v;
        }
      }
      return out;
    };

    const mergedTarget = deepMergeObject(existingTarget, patch);

    if (Object.keys(mergedTarget).length > 0) {
      prevOverrides[relativePath] = mergedTarget;
    }

    const nextNode = { ...node };
    if (Object.keys(prevOverrides).length > 0) {
      nextNode.overrides = prevOverrides;
    } else {
      delete nextNode.overrides;
    }
    return nextNode;
  });
  if (!found) throw new Error(`Template instance "${instancePath}" was not found on this screen.`);
  return edited;
}

export function resetTemplateOverrideInBundle(
  bundle: JsonUiPackageBundle,
  instancePath: string,
  relativeTargetPath?: string,
  resolution?: CanvasResolution,
): JsonUiPackageBundle {
  const screenId = instancePath.split('/').filter(Boolean)[0];
  const draft = screenDraftForEdit(bundle, screenId, resolution);
  const edited = updateNodeInBundle(draft.bundle, instancePath, (node) => {
    if (node.type !== 'templateRef') return node;
    const copy = { ...node };
    if (relativeTargetPath) {
      assertObjectPatchable(node.overrides, 'overrides');
      const overrides = { ...node.overrides };
      let matches: string[];
      try {
        matches = resolveOverrideTargets(bundle, instancePath, node, relativeTargetPath, resolution).matches;
      } catch (error) {
        // Screen selection is already complete. Removing an exact key does not
        // require choosing a master, but inferring slot aliases would.
        if (!(error instanceof AmbiguousTemplateError)) throw error;
        const normalized = normalizeTemplateOverridePath(relativeTargetPath);
        matches = Object.keys(overrides).filter(
          (key) => !key.startsWith('/') && normalizeTemplateOverridePath(key) === normalized,
        );
      }
      for (const key of matches) {
        delete overrides[key];
      }
      if (Object.keys(overrides).length) return { ...copy, overrides };
    }
    delete copy.overrides;
    return copy;
  });
  return draft.commit(edited);
}

/**
 * Push a `templateRef` instance's style/content overrides (excluding instance-local `placement`
 * coordinates) back into its master `viewTemplate`, so all instances across all screens update
 * consistently in a single atomic operation.
 */
export function pushInstanceOverridesToTemplateInBundle(
  bundle: JsonUiPackageBundle,
  instancePath: string,
  resolution?: CanvasResolution,
): { bundle: JsonUiPackageBundle; templateId: string | null; instanceCount: number } {
  const screenId = instancePath.split('/').filter(Boolean)[0];
  const draft = createResolvedScreenDraft(bundle, screenId, resolution, !resolution);
  if (!draft) {
    if (resolution) throw new Error(`Screen '${screenId}' has no active definition at this canvas resolution.`);
    return { bundle, templateId: null, instanceCount: 0 };
  }
  const screenBundle = draft.bundle;
  const instance = findNodeInBundle(screenBundle, instancePath);
  if (!instance || instance.type !== 'templateRef' || !instance.templateId || !instance.overrides) {
    return { bundle, templateId: null, instanceCount: 0 };
  }

  const scopes = listAssetLoadScopes(bundle, draft.authoredAsset);
  const selected = resolution ? undefined : templateForScreenScopes(bundle, scopes, instance.templateId);
  const templateId = resolution
    ? resolveStudioString(instance.templateId, getStudioConstants(bundle, resolution), resolution)
    : selected && resolveTemplateString(instance.templateId, selected.scopes[0]);
  if (!templateId) return { bundle, templateId: null, instanceCount: 0 };
  const tplEntry = resolution
    ? resolveStudioAsset(bundle, 'viewTemplate', templateId, resolution)
    : selected;
  if (!tplEntry) {
    return { bundle, templateId: null, instanceCount: 0 };
  }

  const deepMerge = (
    target: Record<string, unknown>,
    src: Record<string, unknown>,
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...target };
    for (const [k, v] of Object.entries(src)) {
      if (
        v &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        out[k] &&
        typeof out[k] === 'object' &&
        !Array.isArray(out[k])
      ) {
        out[k] = deepMerge(out[k] as Record<string, unknown>, v as Record<string, unknown>);
      } else {
        out[k] = structuredClone(v);
      }
    }
    return out;
  };

  const nextTplAsset = structuredClone(tplEntry.asset);
  const retainedInstanceOverrides = { ...instance.overrides };
  let appliedAny = false;

  for (const [relKey, rawPatch] of Object.entries(instance.overrides)) {
    if (!rawPatch || typeof rawPatch !== 'object') continue;
    const patchObj = rawPatch as Record<string, unknown>;
    if (relKey === '.' || relKey === '') {
      const { placement, events, bindings, labelProps, ...sharedPatch } = patchObj;
      const retainedRoot: Record<string, unknown> = {};
      if (placement !== undefined) retainedRoot.placement = placement;
      if (events !== undefined) retainedRoot.events = events;
      if (bindings !== undefined) retainedRoot.bindings = bindings;
      if (labelProps !== undefined) retainedRoot.labelProps = labelProps;
      if (Object.keys(sharedPatch).length > 0) {
        assertObjectPatchPreservesReferences(nextTplAsset.node, sharedPatch);
        nextTplAsset.node = deepMerge(
          nextTplAsset.node as unknown as Record<string, unknown>,
          sharedPatch,
        ) as unknown as JsonUiNode;
        delete nextTplAsset.node.id;
        if (Object.keys(retainedRoot).length) retainedInstanceOverrides[relKey] = retainedRoot;
        else delete retainedInstanceOverrides[relKey];
        appliedAny = true;
      }
      continue;
    }

    const { events, bindings, labelProps, ...sharedChildPatch } = patchObj;
    const retainedChild: Record<string, unknown> = {};
    if (events !== undefined) retainedChild.events = events;
    if (bindings !== undefined) retainedChild.bindings = bindings;
    if (labelProps !== undefined) retainedChild.labelProps = labelProps;
    if (Object.keys(sharedChildPatch).length === 0) continue;

    const parts = relKey.split('/').filter(Boolean);
    let cursor: JsonUiNode | undefined = nextTplAsset.node;
    for (const part of parts) {
      cursor = cursor?.children?.find((c) => c.id === part);
    }
    if (cursor) {
      assertObjectPatchPreservesReferences(cursor, sharedChildPatch);
      const mergedChild = deepMerge(cursor as unknown as Record<string, unknown>, sharedChildPatch);
      Object.assign(cursor, mergedChild);
      if (Object.keys(retainedChild).length) retainedInstanceOverrides[relKey] = retainedChild;
      else delete retainedInstanceOverrides[relKey];
      appliedAny = true;
    }
  }

  if (!appliedAny) {
    return { bundle, templateId, instanceCount: 0 };
  }

  // Strip only values supplied by this same physical master everywhere the
  // screen loads. A different or uncovered variant still needs its override.
  const templateRef = instance.templateId;
  const allScopesUseUpdatedMaster = scopes.every((scope) => {
    if (selected?.scopes.includes(scope)) return true;
    const registered = listScopedTemplateDefinitions(scope, templateRef);
    const definitions = registered.length ? registered : literalTemplateDefinitions(scope, templateRef);
    return definitions.length > 0 &&
      definitions.every(({ location }) => sameAssetDefinition(location, tplEntry.location));
  });
  let updated = bundle;
  if (allScopesUseUpdatedMaster) {
    const edited = updateNodeInBundle(screenBundle, instancePath, (node) => {
      const copy = { ...node };
      if (Object.keys(retainedInstanceOverrides).length > 0) {
        copy.overrides = retainedInstanceOverrides;
      } else {
        delete copy.overrides;
      }
      return copy;
    });
    updated = draft.commit(edited);
  }
  updated = replaceResolvedStudioAsset(updated, tplEntry, nextTplAsset);

  const usages = countTemplateUsagesInBundle(updated).get(templateId) ?? 1;
  return {
    bundle: updated,
    templateId,
    instanceCount: usages,
  };
}

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Match apply_template_overrides in parser_node.cpp. These would invalidate the
// expanded tree and cannot be represented as property changes.
const TEMPLATE_STRUCTURE_KEYS = new Set([
  'id', 'type', 'children', 'node', 'templateId', 'template_id', 'overrides', 'slots',
]);

function assertTemplateOverride(
  path: string,
  patch: unknown,
): asserts patch is Record<string, unknown> {
  if (FORBIDDEN_PROTO_KEYS.has(path)) throw new Error(`Forbidden override path "${path}".`);
  if (!isPropertyMap(patch)) throw new Error(`Invalid template override "${path}".`);
  assertNoForbiddenProtoKeys(patch, `overrides.${path}`);
  for (const key of Object.keys(patch)) {
    if (TEMPLATE_STRUCTURE_KEYS.has(key)) {
      throw new Error(`Template override cannot replace field: ${key}`);
    }
  }
}

function assertNoForbiddenProtoKeys(value: unknown, pathLabel: string): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoForbiddenProtoKeys(value[i], `${pathLabel}[${i}]`);
    }
    return;
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      throw new Error(`Forbidden property key "${key}" at ${pathLabel}.`);
    }
    assertNoForbiddenProtoKeys((value as Record<string, unknown>)[key], `${pathLabel}.${key}`);
  }
}

function safeApplyMerge(
  targetObj: Record<string, unknown>,
  patchObj: Record<string, unknown>,
  pathLabel: string,
): void {
  for (const key of Object.keys(patchObj)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      throw new Error(`Forbidden property key "${key}" at ${pathLabel}.`);
    }
    const val = patchObj[key];
    assertNoForbiddenProtoKeys(val, `${pathLabel}.${key}`);
    const existing = Object.prototype.hasOwnProperty.call(targetObj, key)
      ? targetObj[key]
      : undefined;
    if (
      val &&
      typeof val === 'object' &&
      !Array.isArray(val) &&
      existing &&
      typeof existing === 'object' &&
      !Array.isArray(existing)
    ) {
      safeApplyMerge(
        existing as Record<string, unknown>,
        val as Record<string, unknown>,
        `${pathLabel}.${key}`,
      );
    } else {
      targetObj[key] = structuredClone(val);
    }
  }
}

const NODE_PATCH_ALIASES = {
  commonProps: 'common_props',
  labelProps: 'label_props',
  buttonProps: 'button_props',
  imageProps: 'image_props',
  rangeProps: 'range_props',
  toggleProps: 'toggle_props',
  dropdownProps: 'dropdown_props',
  textInputProps: 'text_input_props',
  keyboardProps: 'keyboard_props',
  frameViewProps: 'frame_view_props',
  canvasProps: 'canvas_props',
  tableProps: 'table_props',
  lineProps: 'line_props',
  spinnerProps: 'spinner_props',
  mountMode: 'mount_mode',
  styleRefs: 'style_refs',
  interactionRefs: 'interaction_refs',
} as const;

const NODE_PATCH_INNER_ALIASES: Record<string, Record<string, string>> = {
  dropdownProps: { selectedIndex: 'selected_index' },
  textInputProps: { maxLength: 'max_length' },
  layout: {
    flexFlow: 'flex_flow',
    mainAlign: 'main_align',
    crossAlign: 'cross_align',
    gridTemplateColumns: 'grid_template_columns',
    gridTemplateRows: 'grid_template_rows',
  },
  placement: {
    aspectRatio: 'aspect_ratio',
    relativeTo: 'relative_to',
    gridColumn: 'grid_column',
    gridRow: 'grid_row',
    gridColumnSpan: 'grid_column_span',
    gridRowSpan: 'grid_row_span',
    alignSelf: 'align_self',
    flexGrow: 'flex_grow',
  },
};

export function canonicalizeNodePatchAliases<T extends Record<string, unknown>>(
  record: T,
  editedFields?: ReadonlySet<string>,
): T {
  const result: Record<string, unknown> = { ...record };
  for (const [field, alias] of Object.entries(NODE_PATCH_ALIASES)) {
    if ((editedFields && !editedFields.has(field) && !editedFields.has(alias)) || !Object.hasOwn(result, alias))
      continue;
    // The parser looks up interactionRefs by camelCase. Its other aliased node fields use snake_case first.
    if (field !== 'interactionRefs' || result[field] === undefined) result[field] = result[alias];
    delete result[alias];
  }
  for (const [field, aliases] of Object.entries(NODE_PATCH_INNER_ALIASES)) {
    const outerAlias = NODE_PATCH_ALIASES[field as keyof typeof NODE_PATCH_ALIASES];
    const current = result[field];
    if ((editedFields && !editedFields.has(field) && !editedFields.has(outerAlias)) || !isPropertyMap(current))
      continue;
    const canonical = { ...current };
    for (const [key, alias] of Object.entries(aliases)) {
      if (!Object.hasOwn(canonical, alias)) continue;
      canonical[key] = canonical[alias];
      delete canonical[alias];
    }
    result[field] = canonical;
  }
  return result as T;
}

// Universal node-level properties valid on any widget type.
const TEMPLATE_INSTANCE_UNIVERSAL_KEYS = new Set([
  'placement',
  'style',
  'stateStyles',
  'partStyles',
  'styleRefs',
  'layout',
  'commonProps',
  'bindings',
  'events',
  'animations',
  'transform',
  'mountMode',
  'interactionRefs',
]);

// Reuse the SDK's widget owners (e.g. labelProps belongs to label and checkbox,
// never button). Only these blocks have no bindable fields in the SDK table.
const UNBOUND_WIDGET_PROPS = new Map([
  ['buttonProps', ['button']],
  ['spinnerProps', ['spinner']],
]);

function widgetPropertyOwners(key: string) {
  return SDK_WIDGET_BINDING_PROPERTIES.get(key)?.widgets ?? UNBOUND_WIDGET_PROPS.get(key);
}

export function getIncompatibleOverrideField(patch: Record<string, unknown>, nodeType: string) {
  if (Object.hasOwn(patch, 'mountMode') && nodeType !== 'viewScreen') return 'mountMode';
  if (typeof nodeType === 'string' && nodeType.includes('${')) return undefined;
  const fields = Object.keys(patch);
  if (isPropertyMap(patch.bindings)) {
    fields.push(...Object.keys(patch.bindings).map((field) => field.split('.')[0]));
  }
  return fields.find((field) => {
    const owners = widgetPropertyOwners(field);
    return owners
      ? !owners.includes(nodeType)
      : field.endsWith('Props') && field !== 'commonProps' && field !== `${nodeType}Props`;
  });
}

function pickCompatibleInstanceProps(
  source: Record<string, unknown> | undefined,
  targetType: string,
  override = false,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!source || typeof source !== 'object') return out;
  source = canonicalizeNodePatchAliases(source);
  for (const key of Object.keys(source)) {
    const owners = widgetPropertyOwners(key);
    const compatible = owners
      ? targetType === 'templateRef' || targetType?.includes('${') || owners.includes(targetType)
      : override || TEMPLATE_INSTANCE_UNIVERSAL_KEYS.has(key);
    if (compatible && source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

// Slots disappear from the runtime path. Keep their names on the edge they came
// from, not in a global set: `left/body/value` must never match `right/value`.
interface TemplateBranch {
  node: JsonUiNode;
  children: TemplateBranch[];
  via: string[];
  defaultSlotId?: string;
  promotedIds?: string[];
  nestedTemplateId?: string;
}

function nodeWithTemplateChildren(node: JsonUiNode, children: JsonUiNode[]): JsonUiNode {
  return children.length || Array.isArray(node.children) ? { ...node, children } : node;
}

function expandTemplateSlots(
  master: JsonUiTemplateAsset,
  instance?: JsonUiNode,
  strict = false,
): TemplateBranch {
  const legacy = instance?.templateRef as Partial<JsonUiNode> | undefined;
  const slots = {
    ...(isPropertyMap(legacy?.slots) ? legacy.slots : {}),
    ...(isPropertyMap(instance?.slots) ? instance.slots : {}),
  };
  const supplied = Object.keys(slots);
  const used = new Set<string>();
  const anonymous: JsonUiNode[] = [];
  const declared = new Set<string>();
  function collect(node: JsonUiNode) {
    if (node?.type === 'slot') {
      if (node.id) declared.add(node.id);
      else anonymous.push(node);
    }
    if (Array.isArray(node?.children)) node.children.forEach(collect);
  }
  // Legacy input may omit a slot ID. Only infer a key for a one-to-one match;
  // otherwise flatten its defaults and reject any unconsumed supply on detach.
  if (supplied.length) collect(master.node);
  const unmatched = supplied.filter((id) => !declared.has(id));
  const slotId = (node: JsonUiNode) => {
    if (node.id) return node.id;
    if (anonymous.length === 1 && anonymous[0] === node && unmatched.length === 1) {
      return unmatched[0];
    }
    return node === master.node && !supplied.length ? master.id : undefined;
  };

  function expand(node: JsonUiNode, via: string[] = [], defaultSlotId?: string): TemplateBranch[] {
    if (!isPropertyMap(node)) {
      if (strict) throw new Error(`Cannot expand a non-object child in template "${master.id}".`);
      return [];
    }
    if (node?.type !== 'slot') {
      const children = Array.isArray(node?.children)
        ? node.children.flatMap((child) => expand(child))
        : [];
      const value = strict ? canonicalizeNodePatchAliases(node) : node;
      return [{ node: value, children, via, defaultSlotId }];
    }
    const id = slotId(node);
    const provided = id !== undefined && Object.hasOwn(slots, id);
    if (provided && used.has(id)) {
      if (strict) throw new Error(`Duplicate or recursive template slot "${id}".`);
      return [];
    }
    if (provided) used.add(id);
    const content = provided ? slots[id] : node.children ?? [];
    if (!Array.isArray(content)) {
      if (strict) throw new Error(`Template slot "${id ?? ''}" must contain an array.`);
      return [];
    }
    const route = id ? [...via, id] : via;
    const owner = provided ? defaultSlotId : id || defaultSlotId;
    return content.flatMap((child) => expand(child, route, owner));
  }

  const expanded = expand(master.node);
  if (strict) {
    const unused = supplied.find((key) => !used.has(key));
    if (unused !== undefined) {
      throw new Error(`Cannot match supplied slot "${unused}" in "${master.id}".`);
    }
  }
  if (master.node.type !== 'slot') return expanded[0];
  // The authored catalog retains the original child ID even when it will be promoted.
  const id = slotId(master.node);
  if (id) {
    for (const child of expanded) child.via = child.via.slice(1);
  }
  return { node: master.node, via: id ? [id] : [], children: expanded };
}

function templateRootBranch(tree: TemplateBranch, scope?: TemplateLookupScope): TemplateBranch {
  if (tree.node.type !== 'slot') return tree;
  if (tree.children.length !== 1) return { ...tree, node: { type: 'container' } };
  const [child] = tree.children;
  const id = templateChildId(child, scope);
  const promotedIds = id ? [id] : [];
  return { ...child, promotedIds, via: [...tree.via, ...child.via, ...promotedIds] };
}

function templatePathParts(path: string): string[] {
  const normalized = normalizeTemplateOverridePath(path);
  return normalized === '.' ? [] : normalized.split('/');
}

function templateChildId(child: TemplateBranch, scope?: TemplateLookupScope) {
  const id = child.node.id;
  return typeof id === 'string' ? resolveTemplateString(id, scope) : undefined;
}

/** Stop at the next templateRef: its slot names and overrides belong to a new scope. */
function findTemplateTarget(root: TemplateBranch, parts: string[], scope?: TemplateLookupScope) {
  const afterAliases = (branch: TemplateBranch, start: number) => {
    let next = start;
    for (const alias of branch.via) {
      if (parts[next] === alias) next++;
    }
    return next;
  };
  const walk = (start: number) => {
    let branch = root;
    let index = start;
    const ids: string[] = [];
    while (index < parts.length && branch.node.type !== 'templateRef') {
      const direct = branch.children.find((child) => templateChildId(child, scope) === parts[index]);
      if (direct) {
        branch = direct;
        ids.push(parts[index++]);
        continue;
      }
      const throughSlot = branch.children.find((child) => {
        const next = afterAliases(child, index);
        return next > index && next < parts.length && templateChildId(child, scope) === parts[next];
      });
      if (!throughSlot) return undefined;
      index = afterAliases(throughSlot, index);
      ids.push(parts[index++]);
      branch = throughSlot;
    }
    return { branch, remaining: parts.slice(index), path: ids.join('/') || '.' };
  };
  const prefix = afterAliases(root, 0);
  return walk(0) ?? (prefix ? walk(prefix) : undefined);
}

type TemplateEditScope = ReturnType<typeof listAssetLoadScopes>[number];
type EditableTemplate = ResolvedStudioAsset<JsonUiTemplateAsset> & { scopes: TemplateEditScope[] };

// Missing constants still need diagnostics, but a literal edit can identify
// a registered master when both sides contain exactly the same token.
function literalTemplateDefinitions(
  scope: TemplateEditScope,
  ref: string,
): ResolvedStudioAsset<JsonUiTemplateAsset>[] {
  if (!ref.includes('${') || resolveStudioString(ref, scope.constants) !== undefined) return [];
  return scope.entries.flatMap(({ asset, location }) => {
    const template = asset as JsonUiTemplateAsset;
    return template.type === 'viewTemplate' && template.id === ref && template.node
      ? [{ asset: template, location }]
      : [];
  });
}

// Registration takes precedence across all scopes loading this screen.
// Group by physical definition, retaining each scope's constants for validation.
function editableTemplateDefinitions(
  bundle: JsonUiPackageBundle,
  scopes: TemplateEditScope[],
  ref: string,
): EditableTemplate[] {
  const definitions: EditableTemplate[] = [];
  const add = (entry: ResolvedStudioAsset<JsonUiTemplateAsset>, scope: TemplateEditScope) => {
    const existing = definitions.find((item) => sameAssetDefinition(item.location, entry.location));
    if (!existing) definitions.push({ ...entry, scopes: [scope] });
    else if (!existing.scopes.includes(scope)) existing.scopes.push(scope);
  };
  for (const scope of scopes) {
    for (const entry of listScopedTemplateDefinitions(scope, ref)) add(entry, scope);
  }

  if (definitions.length) return definitions;
  for (const scope of scopes) {
    for (const entry of literalTemplateDefinitions(scope, ref)) add(entry, scope);
  }
  if (definitions.length) return definitions;

  // Only standalone files can be a legacy fallback. A template registered
  // exclusively by an unrelated screen variant must never be selected here.
  const registered = new Set(listManifestAssets(bundle).flatMap(({ location }) =>
    'filePath' in location ? [location.filePath] : [],
  ));
  const standalone = templateFiles(bundle).filter(({ filePath }) => !registered.has(filePath));
  for (const scope of scopes) {
    const id = resolveTemplateString(ref, scope);
    for (const { asset, filePath } of standalone) {
      if (resolveTemplateString(asset.id, scope) === id) add({ asset, location: { filePath } }, scope);
    }
  }
  if (definitions.length > 1) {
    throw new AmbiguousTemplateError(`Template "${ref}" has multiple standalone definitions.`);
  }
  return definitions;
}

/** Operations that need a concrete master (detach or push) cannot pick one
 * of several definitions, even if their override paths happen to agree. */
function templateForScreenScopes(
  bundle: JsonUiPackageBundle,
  scopes: TemplateEditScope[],
  ref: string,
): EditableTemplate | undefined {
  const definitions = editableTemplateDefinitions(bundle, scopes, ref);
  if (definitions.length > 1) {
    throw new AmbiguousTemplateError(`Template "${ref}" has multiple definitions. Specify the canvas resolution.`);
  }
  return definitions[0];
}

function activeTemplateResolver(
  bundle: JsonUiPackageBundle,
  scope: TemplateLookupScope,
): TemplateResolver {
  return (ref) => {
    if (typeof ref !== 'string') return undefined;
    const id = resolveTemplateString(ref, scope);
    return resolveStudioAsset(bundle, 'viewTemplate', id, scope.resolution)?.asset;
  };
}

function materializeTemplate(
  master: JsonUiTemplateAsset,
  instance: JsonUiNode,
  resolve: TemplateResolver,
  { editableOverrides, ancestors = [], warnings, scope, lookupOnly }: {
    editableOverrides?: Map<string, Partial<JsonUiNode>>;
    ancestors?: string[];
    warnings?: string[];
    scope?: TemplateLookupScope;
    lookupOnly?: boolean;
  } = {},
): TemplateBranch {
  if (!isPropertyMap(master.node)) throw new Error(`Cannot expand template "${master.id}".`);
  if (ancestors.includes(master.id)) throw new Error(`Template cycle detected at "${master.id}".`);
  // Lookup can read the current supply without replacing its constant reference.
  // Detach still rejects it because an independent node cannot retain that link.
  if (lookupOnly && typeof instance.slots === 'string') {
    const slots = resolveStudioConstant(instance.slots, scope?.constants);
    if (isPropertyMap(slots)) instance = { ...instance, slots: slots as JsonUiNode['slots'] };
  }
  const legacy = instance.templateRef as Partial<JsonUiNode> | undefined;
  for (const source of [legacy, instance]) {
    for (const key of ['slots', 'overrides'] as const) {
      if (source?.[key] !== undefined && !isPropertyMap(source[key])) {
        throw new Error(`Cannot expand template "${master.id}": ${key} must be an object.`);
      }
    }
  }
  const tree = structuredClone(expandTemplateSlots(master, instance, true));
  let root = templateRootBranch(tree, scope);
  // A promoted templateRef occupies the same path. Resolve it before matching
  // aliases so a real child named like the old slot always wins.
  if (root.node.type === 'templateRef') {
    const id = root.node.templateId;
    const inner = id && resolve(id);
    if (!inner) throw new Error(`Template master "${id}" could not be found.`);
    const nested = materializeTemplate(inner, root.node, resolve, {
      ancestors: [...ancestors, master.id], warnings, scope, lookupOnly,
    });
    root = {
      ...nested,
      via: [...root.via, ...nested.via],
      promotedIds: [...(root.promotedIds ?? []), ...(nested.promotedIds ?? [])],
      defaultSlotId: nested.defaultSlotId ?? root.defaultSlotId,
      nestedTemplateId: nested.nestedTemplateId ?? inner.id,
    };
  }
  const rootType = resolveTemplateString(root.node.type, scope);
  if (tree.node.type === 'slot') {
    // Slot defaults < replacement < direct instance props < override layers.
    const node: JsonUiNode = { type: root.node.type };
    safeApplyMerge(node, pickCompatibleInstanceProps(tree.node, rootType), master.id);
    assertObjectPatchPreservesReferences(node, root.node);
    safeApplyMerge(node, root.node, master.id);
    root.node = node;
  }
  root.node.id = instance.id;
  for (const source of [legacy, instance]) {
    if (!isPropertyMap(source)) continue;
    const props = pickCompatibleInstanceProps(source, rootType);
    assertObjectPatchPreservesReferences(root.node, props);
    safeApplyMerge(root.node, props, master.id);
  }

  for (const layer of [legacy?.overrides, instance.overrides]) {
    if (!layer) continue;
    for (const [path, patch] of Object.entries(layer)) {
      assertTemplateOverride(path, patch);
      const target = findTemplateTarget(root, templatePathParts(path), scope);
      if (!target || target.remaining.length) {
        if (layer === legacy?.overrides) {
          warnings?.push(localize(
            `已跳过模板「${master.id}」中找不到目标「${path}」的旧版覆盖。`,
            `Skipped legacy override "${path}" in "${master.id}" because its target no longer exists.`,
          ));
          continue;
        }
        throw new Error(`Template override target "${path}" was not found in "${master.id}".`);
      }
      const { node } = target.branch;
      const props = pickCompatibleInstanceProps(patch, resolveTemplateString(node.type, scope), true);
      assertObjectPatchPreservesReferences(node, props);
      // The inspector edits only the outer layer. Keep the inherited values
      // available for reset, merging aliases in the same order as detach.
      if (editableOverrides && layer === instance.overrides) {
        const override = editableOverrides.get(target.path) ?? {};
        assertObjectPatchPreservesReferences(override, props);
        safeApplyMerge(override, props, `overrides.${path}`);
        editableOverrides.set(target.path, override);
      } else {
        safeApplyMerge(node, props, `overrides.${path}`);
      }
    }
  }
  return root;
}

export function detachTemplateWithPaths(
  bundle: JsonUiPackageBundle,
  instancePath: string,
  resolution?: CanvasResolution,
  unbind?: { path: string; field: string },
) {
  const screenId = instancePath.split('/').filter(Boolean)[0];
  const draft = screenDraftForEdit(bundle, screenId, resolution);
  const scopes = resolution ? undefined : listAssetLoadScopes(bundle, draft.authoredAsset);
  const canvasScope = resolution && templateLookupScope(bundle, resolution);
  const active = canvasScope && activeTemplateResolver(bundle, canvasScope);
  const visiting = new Set<string>();
  const remappedPaths: Array<{ oldPath: string; newPath: string }> = [];
  const warnings: string[] = [];
  function detach(
    instance: JsonUiNode,
    path: string,
    parts?: string[],
    eligible = scopes,
  ): JsonUiNode {
    const id = instance.templateId;
    if (instance.type !== 'templateRef' || !id) {
      throw new Error(`Node "${instancePath}" is not a templateRef instance.`);
    }
    if (visiting.has(id)) throw new Error(`Template cycle detected while detaching "${id}".`);
    visiting.add(id);
    const selected = eligible && templateForScreenScopes(bundle, eligible, id);
    const master = selected?.asset ?? active?.(id);
    const scope = selected?.scopes[0] ?? canvasScope;
    const resolve: TemplateResolver | undefined = selected
      ? (ref) => templateForScreenScopes(bundle, selected.scopes, ref)?.asset
      : active;
    if (!master || !resolve) throw new Error(`Template master "${id}" could not be found.`);
    const root = materializeTemplate(master, instance, resolve, { warnings, scope });
    for (const promoted of root.promotedIds ?? []) {
      if (!root.children.some((child) => templateChildId(child, scope) === promoted)) {
        remappedPaths.push({ oldPath: `${path}/${promoted}`, newPath: path });
      }
    }
    const target = parts && findTemplateTarget(root, parts, scope);
    if (parts && !target) {
      throw new Error(`Target node "${unbind?.path}" was not found in "${instancePath}".`);
    }
    if (unbind && target && target.branch.node.type !== 'templateRef') {
      const { node } = target.branch;
      if (!isPropertyMap(node.bindings) || !Object.hasOwn(node.bindings, unbind.field)) {
        throw new Error(`Binding field "${unbind.field}" was not found on "${unbind.path}".`);
      }
      const bindings = { ...node.bindings };
      delete bindings[unbind.field];
      if (Object.keys(bindings).length) node.bindings = bindings;
      else delete node.bindings;
    }
    const toNode = (branch: TemplateBranch, currentPath: string): JsonUiNode => {
      const { node, children } = branch;
      if (node.type === 'templateRef') {
        // A legacy slot root cannot stay as a standalone SDK widget. Keep
        // ordinary nested instances linked unless the unbind targets them.
        if (target?.branch === branch) return detach(node, currentPath, target.remaining, selected?.scopes);
        if (node.templateId && resolve(node.templateId)?.node?.type === 'slot') {
          return detach(node, currentPath, undefined, selected?.scopes);
        }
      }
      return nodeWithTemplateChildren(
        node, children.map((child) => toNode(child, `${currentPath}/${templateChildId(child, scope)}`)),
      );
    };
    const result = toNode(root, path);
    visiting.delete(id);
    return result;
  }

  // Work on a private tree, then publish exactly one screen edit, including nested unbinds.
  let found = false;
  let edited = updateNodeInBundle(draft.bundle, instancePath, (instance) => {
    found = true;
    return detach(instance, instancePath, unbind && templatePathParts(unbind.path));
  });
  if (!found) throw new Error(`Node "${instancePath}" is not a templateRef instance.`);
  for (const { oldPath, newPath } of remappedPaths) {
    edited = remapScreenNodeReferences(edited, oldPath, newPath);
  }
  return { bundle: draft.commit(edited), remappedPaths, warnings };
}

export function detachTemplateInstanceInBundle(
  bundle: JsonUiPackageBundle,
  instancePath: string,
  resolution?: CanvasResolution,
): JsonUiPackageBundle {
  return detachTemplateWithPaths(bundle, instancePath, resolution).bundle;
}

// --- Alignment Bar (Single or Multi-Selection in Free Layout) ---

export function alignSelectedNodes2DInBundle(
  bundle: JsonUiPackageBundle,
  targetPaths: string[],
  align: {
    horizontal?: 'left' | 'centerX' | 'right';
    vertical?: 'top' | 'centerY' | 'bottom';
  },
  frameByPath: Map<string, WasmResolvedFrame>,
  parentFrame: WasmResolvedFrame | null,
  density = 1,
): JsonUiPackageBundle {
  const frames = targetPaths
    .map((p) => ({ path: p, frame: frameByPath.get(p) }))
    .filter((item): item is { path: string; frame: WasmResolvedFrame } => Boolean(item.frame));

  if (frames.length === 0 || (!align.horizontal && !align.vertical)) return bundle;

  // Single selection aligns against parent's inner content box; multi-selection aligns against combined selection bounds
  let refLeft: number;
  let refRight: number;
  let refTop: number;
  let refBottom: number;

  if (frames.length === 1 && parentFrame) {
    refLeft = parentFrame.contentX;
    refRight = parentFrame.contentX + parentFrame.contentWidth;
    refTop = parentFrame.contentY;
    refBottom = parentFrame.contentY + parentFrame.contentHeight;
  } else {
    refLeft = Math.min(...frames.map((f) => f.frame.x));
    refRight = Math.max(...frames.map((f) => f.frame.x + f.frame.width));
    refTop = Math.min(...frames.map((f) => f.frame.y));
    refBottom = Math.max(...frames.map((f) => f.frame.y + f.frame.height));
  }

  const refMidX = Math.round((refLeft + refRight) / 2);
  const refMidY = Math.round((refTop + refBottom) / 2);

  const moves = frames.map(({ path, frame }) => {
    let targetX = frame.x;
    let targetY = frame.y;
    switch (align.horizontal) {
      case 'left':
        targetX = refLeft;
        break;
      case 'centerX':
        targetX = Math.round(refMidX - frame.width / 2);
        break;
      case 'right':
        targetX = refRight - frame.width;
        break;
    }
    switch (align.vertical) {
      case 'top':
        targetY = refTop;
        break;
      case 'centerY':
        targetY = Math.round(refMidY - frame.height / 2);
        break;
      case 'bottom':
        targetY = refBottom - frame.height;
        break;
    }
    const dx = targetX - frame.x;
    const dy = targetY - frame.y;
    return {
      path,
      nextLocalX: frame.localX + dx,
      nextLocalY: frame.localY + dy,
      deltaX: dx,
      deltaY: dy,
    };
  });

  return applyFreeMoveToBundle(bundle, moves, density);
}

export function alignSelectedNodesInBundle(
  bundle: JsonUiPackageBundle,
  targetPaths: string[],
  alignment: AlignmentKind,
  frameByPath: Map<string, WasmResolvedFrame>,
  parentFrame: WasmResolvedFrame | null,
  density = 1,
): JsonUiPackageBundle {
  const horizontal =
    alignment === 'left' || alignment === 'centerX' || alignment === 'right'
      ? alignment
      : undefined;
  const vertical =
    alignment === 'top' || alignment === 'centerY' || alignment === 'bottom'
      ? alignment
      : undefined;
  return alignSelectedNodes2DInBundle(
    bundle,
    targetPaths,
    { horizontal, vertical },
    frameByPath,
    parentFrame,
    density,
  );
}

/**
 * Helper to update a nested style object cleanly, deleting undefined/empty fields.
 */
export function patchStyleObject(
  prev: JsonUiStyle | undefined,
  patch: Partial<JsonUiStyle>,
): JsonUiStyle {
  assertObjectPatchable(prev, 'style');
  const next: JsonUiStyle = { ...prev };
  for (const [k, v] of Object.entries(patch)) {
    const snake = normalizeSdkEnum(k);
    const camel = k.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
    if (snake !== k) delete next[snake];
    if (camel !== k) delete next[camel];
    if (v === undefined || v === '') {
      delete next[k];
    } else {
      next[k] = v;
    }
  }
  return next;
}

export function assertObjectPatchable(value: unknown, field: string): void {
  if (typeof value === 'string') {
    throw new Error(
      `Cannot partially edit '${field}' backed by '${value}'. Use upsert_tokens to edit the referenced constant or replace the entire object.`,
    );
  }
}

export function mergeObjectPatch<T extends object>(
  base: T | undefined,
  patch: Partial<T>,
  field: string,
): T {
  assertObjectPatchable(base, field);
  assertObjectPatchable(patch, field);
  return { ...base, ...patch } as T;
}

export function assertObjectPatchPreservesReferences(
  before: Record<string, unknown>,
  patch: Record<string, unknown>,
): void {
  const checkMerge = (base: unknown, delta: unknown, path: string) => {
    if (!isPropertyMap(delta)) return;
    assertObjectPatchable(base, path);
    if (!isPropertyMap(base)) return;
    for (const [key, value] of Object.entries(delta)) {
      const snake = normalizeSdkEnum(key);
      const camel = key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
      const prior = Object.hasOwn(base, snake) ? base[snake] : base[camel];
      checkMerge(prior, value, path ? `${path}.${key}` : key);
    }
  };
  checkMerge(before, patch, '');
}

// --- ScreenFlow Management ---

type ScreenFlowEntry = { filePath: string; flow: JsonUiScreenFlow; location: AssetLocation };

function listAuthoredScreenFlowsInBundle(
  bundle: JsonUiPackageBundle,
  resolution?: CanvasResolution,
): ScreenFlowEntry[] {
  const entries: ScreenFlowEntry[] = [];
  const seenFiles = new Set<string>();
  const add = (raw: unknown, location: AssetLocation) => {
    if (
      raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      (raw as { type?: string }).type === 'screenFlow' &&
      typeof (raw as { id?: string }).id === 'string'
    ) {
      if ('filePath' in location) {
        if (seenFiles.has(location.filePath)) return;
        seenFiles.add(location.filePath);
      }
      entries.push({
        filePath: 'filePath' in location ? location.filePath : 'root.json',
        flow: raw as JsonUiScreenFlow,
        location,
      });
    }
  };
  const registrations = resolution
    ? listResolvedStudioAssets(bundle, 'screenFlow', resolution)
    : listManifestAssets(bundle);
  for (const { asset, location } of registrations) add(asset, location);
  if (!resolution) {
    // Include unregistered files for project-wide diagnostics and maintenance.
    for (const [filePath, raw] of Object.entries(bundle.files)) add(raw, { filePath });
  }
  return entries;
}

export function resolveScreenFlowTransitionForSource(
  flows: readonly { flow: JsonUiScreenFlow }[] | readonly JsonUiScreenFlow[],
  sourceScreenId: string,
  action: string,
): JsonUiScreenFlowTransition | undefined {
  const cleanAction = action.trim();
  if (!cleanAction || !sourceScreenId) return undefined;
  const flowList = flows.map((item) => ('flow' in item ? item.flow : item));
  // Only flows that own `sourceScreenId` (via `screens[]`) can govern transitions from it.
  const owningFlows = flowList.filter(
    (flow) => Array.isArray(flow.screens) && flow.screens.includes(sourceScreenId),
  );
  if (owningFlows.length === 0) return undefined;

  // Global explicit-first precedence across owning flows: check explicit `from` in all owning flows
  // before falling back to any wildcard (`from` omitted or empty).
  for (const flow of owningFlows) {
    const transitions = Array.isArray(flow.transitions) ? flow.transitions : [];
    const explicitMatch = transitions.find(
      (tr) =>
        isFlowTransition(tr) &&
        tr.action === cleanAction &&
        Array.isArray(tr.from) &&
        tr.from.length > 0 &&
        !tr.from.includes('*') &&
        tr.from.includes(sourceScreenId),
    );
    if (explicitMatch) return explicitMatch;
  }
  for (const flow of owningFlows) {
    const transitions = Array.isArray(flow.transitions) ? flow.transitions : [];
    const wildcardMatch = transitions.find(
      (tr) =>
        isFlowTransition(tr) &&
        tr.action === cleanAction &&
        (!Array.isArray(tr.from) || tr.from.length === 0 || tr.from.includes('*')),
    );
    if (wildcardMatch) return wildcardMatch;
  }
  return undefined;
}

export function listScreenFlowsInBundle(
  bundle: JsonUiPackageBundle,
  resolution?: CanvasResolution,
): ScreenFlowEntry[] {
  const entries = listAuthoredScreenFlowsInBundle(bundle, resolution);
  if (resolution) {
    const constants = getStudioConstants(bundle, resolution);
    return entries.map((entry) => ({
      ...entry,
      flow: resolveScreenFlowForRead(entry.flow, constants, resolution),
    }));
  }
  const scopes = getManifestScreenScopes(bundle);
  return entries.map((entry) => {
    const scope = scopesForAsset(scopes, entry.location)[0] ?? scopes[0];
    return { ...entry, flow: resolveScreenFlowForRead(entry.flow, scope.constants) };
  });
}

function replaceScreenFlowInBundle(
  bundle: JsonUiPackageBundle,
  { flow, location }: ScreenFlowEntry,
  replacement: JsonUiScreenFlow | undefined,
): JsonUiPackageBundle {
  return replaceResolvedStudioAsset(bundle, { asset: flow, location }, replacement);
}

function sameAssetDefinition(first: AssetLocation, second: AssetLocation): boolean {
  if ('filePath' in first) return 'filePath' in second && first.filePath === second.filePath;
  return (
    'assetIndex' in second &&
    first.assetIndex === second.assetIndex &&
    first.variantIndex === second.variantIndex
  );
}

function getManifestScreenScopes(bundle: JsonUiPackageBundle) {
  return listManifestScopes(bundle).map((scope) => {
    const screenIds = new Set<string>();
    for (const asset of scope.assets) {
      const screen = asset as Partial<JsonUiScreenAsset>;
      if (screen.type !== 'viewScreen' || typeof screen.id !== 'string') continue;
      const id = resolveStudioString(screen.id, scope.constants);
      if (id) screenIds.add(id);
    }
    return { ...scope, screenIds };
  });
}

type ManifestScreenScope = ReturnType<typeof getManifestScreenScopes>[number];

function scopesForAsset<Scope extends Pick<ManifestScreenScope, 'entries'>>(
  scopes: Scope[],
  target: AssetLocation,
) {
  return scopes.filter(({ entries }) =>
    entries.some(({ location }) => sameAssetDefinition(location, target)),
  );
}

function resolveFlowScreenIds(
  screens: unknown,
  constants: Record<string, unknown> | undefined,
  resolution?: CanvasResolution,
) {
  const resolved = resolveStudioConstant(screens, constants);
  return Array.isArray(resolved)
    ? resolved.flatMap((id) => {
        const screenId =
          typeof id === 'string' ? resolveStudioString(id, constants, resolution) : undefined;
        return screenId ? [screenId] : [];
      })
    : [];
}

function isFlowTransition(value: unknown): value is JsonUiScreenFlowTransition {
  return isPropertyMap(value) && typeof value.action === 'string' && typeof value.to === 'string';
}

function resolveFlowTransitionSources(
  from: unknown,
  constants: Record<string, unknown> | undefined,
  resolution?: CanvasResolution,
): string[] | undefined {
  if (from === undefined) return [];
  const resolved = resolveStudioConstant(from, constants);
  if (!Array.isArray(resolved)) return undefined;
  const ids = resolveFlowScreenIds(resolved, constants, resolution);
  return ids.length === resolved.length ? ids : undefined;
}

function resolveFlowTransitions(
  transitions: unknown,
  constants: Record<string, unknown> | undefined,
) {
  const list = resolveStudioConstant(transitions, constants);
  return Array.isArray(list)
    ? list.map((item) => resolveStudioConstant(item, constants))
    : undefined;
}

function resolveScreenFlowForRead(
  flow: JsonUiScreenFlow,
  constants: Record<string, unknown> | undefined,
  resolution?: CanvasResolution,
): JsonUiScreenFlow {
  const screens = resolveStudioConstant(flow.screens, constants);
  const transitions = resolveFlowTransitions(flow.transitions, constants);
  return {
    ...flow,
    initial:
      typeof flow.initial === 'string'
        ? (resolveStudioString(flow.initial, constants, resolution) ?? flow.initial)
        : '',
    screens: Array.isArray(screens)
      ? resolveFlowScreenIds(screens, constants, resolution)
      : flow.screens,
    transitions: transitions?.every(isFlowTransition)
      ? transitions.map((tr) => ({
          ...tr,
          action: resolveStudioString(tr.action, constants, resolution) ?? tr.action,
          to: resolveStudioString(tr.to, constants, resolution) ?? tr.to,
          ...(tr.from !== undefined && {
            from: resolveFlowTransitionSources(tr.from, constants, resolution),
          }),
        }))
      : undefined,
  };
}

function copyEditableFlowTransitions(flow: JsonUiScreenFlow): JsonUiScreenFlowTransition[] {
  if (flow.transitions === undefined) return [];
  if (!Array.isArray(flow.transitions)) {
    throw new Error(
      `Cannot edit transitions in screenFlow '${flow.id}': use an explicit transitions array before editing.`,
    );
  }
  return [...flow.transitions];
}

function enrollScreenFlowMembers(
  flow: JsonUiScreenFlow,
  screenIds: string[],
  scopes: ManifestScreenScope[],
): string[] {
  const resolvedMembers = scopes.map(({ constants }) =>
    resolveFlowScreenIds(flow.screens, constants),
  );
  const additions = screenIds.filter(
    (id) => !resolvedMembers.every((members) => members.includes(id)),
  );
  if (additions.length === 0) return flow.screens;
  if (
    !Array.isArray(flow.screens) ||
    additions.some((id) => resolvedMembers.some((members) => members.includes(id)))
  ) {
    throw new Error(
      `Cannot add screen(s) to screenFlow '${flow.id}' with variant-dependent or constant-backed membership.`,
    );
  }
  return [...flow.screens, ...new Set(additions)];
}

export function ensureMainScreenFlow(
  bundle: JsonUiPackageBundle,
  initialScreenId?: string,
  resolution?: CanvasResolution,
): { bundle: JsonUiPackageBundle; flowId: string; filePath: string } {
  const existing = listAuthoredScreenFlowsInBundle(bundle, resolution);
  const authoredFlows = resolution ? listAuthoredScreenFlowsInBundle(bundle) : existing;
  const scopes = getManifestScreenScopes(bundle);
  const currentConstants = resolution
    ? getStudioConstants(bundle, resolution)
    : scopes[0].constants;
  const first =
    existing.find(
      ({ flow }) =>
        initialScreenId &&
        resolveFlowScreenIds(flow.screens, currentConstants).includes(initialScreenId),
    ) ?? existing[0];
  if (!first && resolution) {
    // An unresolved registration could already supply the flow for this canvas.
    listResolvedStudioAssets(bundle, 'screenFlow', resolution, { omitAmbiguous: false });
  }
  const activeScreenRegistrations = listManifestAssets(bundle, resolution).filter(
    ({ asset, confirmed }) =>
      confirmed && (asset as Partial<JsonUiScreenAsset>).type === 'viewScreen',
  );
  const initialScreen =
    activeScreenRegistrations.find(({ asset }) => {
      const { id } = asset as JsonUiScreenAsset;
      return (
        typeof id === 'string' &&
        initialScreenId &&
        resolveStudioString(id, currentConstants) === initialScreenId
      );
    }) ?? activeScreenRegistrations[0];
  const newFlowScope = initialScreen?.location.variantIndex;
  const flowScopes = first
    ? scopesForAsset(scopes, first.location)
    : scopes.filter(
        ({ entries }) =>
          newFlowScope === undefined ||
          entries.some(({ location }) => location.variantIndex === newFlowScope),
      );
  if (first && flowScopes.length === 0) {
    throw new Error(
      `Cannot edit screenFlow '${first.flow.id}': it has no registered scope in root.json.`,
    );
  }
  const claimed = new Set(
    authoredFlows.flatMap(({ flow, location }) =>
      scopesForAsset(scopes, location).flatMap(({ constants }) =>
        resolveFlowScreenIds(flow.screens, constants),
      ),
    ),
  );
  const allScreenIds = bundle.files['root.json']
    ? [...(flowScopes[0]?.screenIds ?? [])].filter((id) =>
        flowScopes.every(({ screenIds }) => screenIds.has(id)),
      )
    : listScreensInBundle(bundle).map(({ screen }) => screen.id);
  const missing = allScreenIds.filter((id) => !claimed.has(id));
  if (first) {
    // Only enroll unclaimed screens that are present wherever this flow loads.
    if (missing.length === 0) {
      return { bundle, flowId: first.flow.id, filePath: first.filePath };
    }
    const updatedFlow = {
      ...first.flow,
      screens: enrollScreenFlowMembers(first.flow, missing, flowScopes),
    };
    return {
      bundle: replaceScreenFlowInBundle(bundle, first, updatedFlow),
      flowId: updatedFlow.id,
      filePath: first.filePath,
    };
  }

  const flowIds = new Set(authoredFlows.map(({ flow }) => flow.id));
  let flowId = 'main';
  let suffix = 2;
  while (flowIds.has(flowId) || Object.hasOwn(bundle.files, `flows/${flowId}.json`)) {
    flowId = `main_${suffix++}`;
  }
  const flowFile = `flows/${flowId}.json`;
  const initId =
    initialScreenId && missing.includes(initialScreenId) ? initialScreenId : missing[0];
  if (!initId)
    throw new Error('Cannot create a screenFlow without a screen registered in its scope.');
  const nextFiles = structuredClone(bundle.files);
  nextFiles[flowFile] = {
    type: 'screenFlow',
    id: flowId,
    screens: missing,
    initial: initId,
    transitions: [],
  } satisfies JsonUiScreenFlow;
  ensureRootAssetRegistered(nextFiles, flowFile, false, newFlowScope);
  return { bundle: withBinaryAssets(nextFiles, bundle), flowId, filePath: flowFile };
}

export function updateScreenFlowInitial(
  bundle: JsonUiPackageBundle,
  flowId: string,
  initialScreenId: string,
  resolution?: CanvasResolution,
): JsonUiPackageBundle {
  const entry = listAuthoredScreenFlowsInBundle(bundle, resolution).find(
    (f) => f.flow.id === flowId,
  );
  if (!entry)
    throw new Error(`ScreenFlow '${flowId}' is not registered at this canvas resolution.`);
  const scopes = scopesForAsset(getManifestScreenScopes(bundle), entry.location);
  const missing = scopes.find(({ screenIds }) => !screenIds.has(initialScreenId));
  if (scopes.length === 0 || missing) {
    throw new Error(
      `Cannot set '${initialScreenId}' as initial for screenFlow '${flowId}': ${missing ? `the screen is not registered in ${missing.label}` : 'the flow has no registered scope in root.json'}.`,
    );
  }
  return replaceScreenFlowInBundle(bundle, entry, {
    ...entry.flow,
    initial: initialScreenId,
    screens: enrollScreenFlowMembers(entry.flow, [initialScreenId], scopes),
  });
}

export function upsertScreenFlowTransition(
  bundle: JsonUiPackageBundle,
  flowId: string,
  transition: JsonUiScreenFlowTransition,
  editIndex?: number,
  resolution?: CanvasResolution,
): JsonUiPackageBundle {
  const ensured = ensureMainScreenFlow(bundle, undefined, resolution);
  const flows = listAuthoredScreenFlowsInBundle(ensured.bundle, resolution);
  const entry = flows.find((f) => f.flow.id === flowId) ?? flows[0];
  if (!entry) return ensured.bundle;

  const flowCopy = structuredClone(entry.flow);
  const scopes = scopesForAsset(getManifestScreenScopes(ensured.bundle), entry.location);
  const screenIds = [transition.to, ...(transition.from ?? [])];
  if (
    scopes.length === 0 ||
    scopes.some(({ screenIds: available }) => screenIds.some((id) => !available.has(id)))
  ) {
    throw new Error(
      `Cannot update transition in screenFlow '${flowId}': the source and destination screens must be registered wherever the flow loads.`,
    );
  }
  flowCopy.screens = enrollScreenFlowMembers(flowCopy, screenIds, scopes);

  const transitions = copyEditableFlowTransitions(flowCopy);
  const normalized: JsonUiScreenFlowTransition = {
    from: transition.from && transition.from.length > 0 ? [...transition.from] : [],
    action: transition.action.trim(),
    to: transition.to,
  };
  if (editIndex !== undefined && editIndex >= 0 && editIndex < transitions.length) {
    transitions[editIndex] = normalized;
  } else {
    transitions.push(normalized);
  }
  flowCopy.transitions = transitions;
  return replaceScreenFlowInBundle(ensured.bundle, entry, flowCopy);
}

export function removeScreenFlowTransition(
  bundle: JsonUiPackageBundle,
  flowId: string,
  index: number,
  resolution?: CanvasResolution,
): JsonUiPackageBundle {
  const entry = listAuthoredScreenFlowsInBundle(bundle, resolution).find(
    (f) => f.flow.id === flowId,
  );
  if (!entry) return bundle;
  const flowCopy = structuredClone(entry.flow);
  const transitions = copyEditableFlowTransitions(flowCopy);
  if (index < 0 || index >= transitions.length) return bundle;
  transitions.splice(index, 1);
  flowCopy.transitions = transitions;
  return replaceScreenFlowInBundle(bundle, entry, flowCopy);
}

/**
 * One-click wiring from a selected widget (e.g. a button) to navigate to `targetScreenId`
 * via a compatible `screenFlow`. Generates a unique `action` if none is set on the clicked event.
 */
function hasUnresolvedEventValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasUnresolvedEventValue);
  if (isPropertyMap(value)) return Object.values(value).some(hasUnresolvedEventValue);
  return value === undefined;
}

function resolveEventsForWiring(
  authored: unknown,
  constants: Record<string, unknown> | undefined,
  widgetPath: string,
): JsonUiEventBinding[] {
  if (authored === undefined) return [];
  const invalidEvents = () =>
    new Error(`Cannot wire '${widgetPath}': its events could not be expanded without losing data.`);
  const events = resolveStudioConstant(authored, constants);
  if (!Array.isArray(events)) throw invalidEvents();
  return events.map((item) => {
    const event = resolveStudioConstant(item, constants);
    if (!isPropertyMap(event) || typeof event.type !== 'string') throw invalidEvents();
    if ((authored !== events || item !== event) && hasUnresolvedEventValue(event)) {
      throw invalidEvents();
    }
    const type = resolveStudioString(event.type, constants);
    const action =
      typeof event.action === 'string' ? resolveStudioString(event.action, constants) : undefined;
    if (!type || (event.action !== undefined && action === undefined)) throw invalidEvents();
    return { ...event, type: type as JsonUiEventType, ...(action !== undefined && { action }) };
  });
}

function eventListSignature(events: JsonUiEventBinding[]): string {
  return JSON.stringify(events, (_key, value: unknown) =>
    isPropertyMap(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
}

function findTemplateWiringNode(
  master: JsonUiNode,
  instance: JsonUiNode,
  relativePath: string,
  constants: Record<string, unknown> | undefined,
  resolution?: CanvasResolution,
): JsonUiNode | undefined {
  if (relativePath === '.') return master;
  let node: JsonUiNode | undefined = master;
  // The parser fills slots, then applies overrides before expanding nested templateRefs.
  for (const id of relativePath.split('/')) {
    if (!node || node.type === 'templateRef') return undefined;
    const children: JsonUiNode[] = (node.children ?? []).flatMap((child) =>
      child.type === 'slot' && child.id
        ? (instance.slots?.[child.id] ?? child.children ?? [])
        : [child],
    );
    node = children.find(
      (child) => child.id && resolveStudioString(child.id, constants, resolution) === id,
    );
  }
  return node?.type === 'templateRef' ? undefined : node;
}

export function wireWidgetNavigateToScreen(
  bundle: JsonUiPackageBundle,
  widgetPath: string,
  targetScreenId: string,
  opts?: {
    action?: string;
    eventType?: JsonUiEventType;
    resolution?: CanvasResolution;
    disambiguateWidgetAction?: boolean;
  },
): { bundle: JsonUiPackageBundle; action: string | null; flowFilePath?: string } {
  const segs = widgetPath.split('/').filter(Boolean);
  if (segs.length < 2) return { bundle, action: null };
  const sourceScreenId = segs[0];

  const resolution = opts?.resolution;
  const draft = createResolvedScreenDraft(bundle, sourceScreenId, resolution);
  if (!draft) return { bundle, action: null };
  let nodePath = widgetPath;
  let widgetNode = findNodeInBundle(draft.bundle, nodePath);
  while (!widgetNode && nodePath.lastIndexOf('/') > 0) {
    nodePath = nodePath.slice(0, nodePath.lastIndexOf('/'));
    const ancestor = findNodeInBundle(draft.bundle, nodePath);
    if (ancestor?.type === 'templateRef') widgetNode = ancestor;
  }
  if (!widgetNode) return { bundle, action: null };

  const manifestScopes = getManifestScreenScopes(bundle);
  const constants = resolution
    ? getStudioConstants(bundle, resolution)
    : manifestScopes[0].constants;
  const relativePath =
    widgetNode.type === 'templateRef' ? widgetPath.slice(nodePath.length + 1) || '.' : undefined;
  const matchingEventOverride =
    relativePath &&
    Object.entries(widgetNode.overrides ?? {})
      .filter(
        ([key, props]) =>
          !key.startsWith('/') &&
          normalizeTemplateOverridePath(key) === relativePath &&
          isPropertyMap(props) &&
          Object.hasOwn(props, 'events'),
      )
      .at(-1);
  const overrideKey = matchingEventOverride ? matchingEventOverride[0] : relativePath;
  const overrideEvents = matchingEventOverride ? matchingEventOverride[1].events : undefined;
  // A descendant must exist wherever the instance loads, even when it already overrides events.
  const templateRef =
    relativePath && (relativePath !== '.' || overrideEvents == null)
      ? widgetNode.templateId
      : undefined;
  const templateId = templateRef && resolveStudioString(templateRef, constants, resolution);
  const master = templateId
    ? resolveStudioAsset(bundle, 'viewTemplate', templateId, resolution)?.asset
    : undefined;
  if (templateRef && relativePath === '.' && !master) {
    throw new Error(
      `Cannot resolve template '${templateRef}' to inherit events for '${widgetPath}'.`,
    );
  }
  const templateNode =
    master && relativePath
      ? findTemplateWiringNode(master.node, widgetNode, relativePath, constants, resolution)
      : undefined;
  if (relativePath && relativePath !== '.' && !templateNode) return { bundle, action: null };
  const sourceEvents = relativePath ? (overrideEvents ?? templateNode?.events) : widgetNode.events;

  const target = resolveStudioAsset(bundle, 'viewScreen', targetScreenId, resolution);
  if (!target) {
    throw new Error(`Target screen '${targetScreenId}' not found at this canvas resolution.`);
  }

  const canWire = (scopes: ManifestScreenScope[]) =>
    scopes.length > 0 &&
    scopes.every(({ screenIds }) => screenIds.has(sourceScreenId) && screenIds.has(targetScreenId));
  const scopesForNewFlow = (scope?: number) =>
    manifestScopes.filter(
      ({ entries }) =>
        scope === undefined || entries.some(({ location }) => location.variantIndex === scope),
    );

  const activeFlows = listResolvedStudioAssets(bundle, 'screenFlow', resolution, {
    omitAmbiguous: false,
  });
  const sourceFlows = activeFlows.filter(({ asset }) =>
    resolveFlowScreenIds(asset.screens, constants).includes(sourceScreenId),
  );
  const flowCandidates = sourceFlows.length > 0 ? sourceFlows : activeFlows;
  const resolvedFlow = flowCandidates.find(({ location }) =>
    canWire(scopesForAsset(manifestScopes, location)),
  );

  let flowScope: number | undefined;
  if (!resolvedFlow && !canWire(scopesForNewFlow())) {
    flowScope = [draft.location.variantIndex, target.location.variantIndex].find(
      (scope) => scope !== undefined && canWire(scopesForNewFlow(scope)),
    );
  }
  if (!resolvedFlow && (flowCandidates.length > 0 || !canWire(scopesForNewFlow(flowScope)))) {
    throw new Error(
      `Cannot wire '${sourceScreenId}' to '${targetScreenId}': no screenFlow scope guarantees that both screens are registered in every variant where the flow loads.`,
    );
  }

  let flowFilePath =
    resolvedFlow && 'filePath' in resolvedFlow.location
      ? resolvedFlow.location.filePath
      : undefined;
  let flow = resolvedFlow?.asset;
  if (!flow) {
    const usedIds = new Set(
      listAuthoredBundleAssets(bundle).flatMap((asset) => {
        const entry = asset as Partial<JsonUiScreenFlow> | undefined;
        return entry?.type === 'screenFlow' ? [entry.id] : [];
      }),
    );
    let id = 'main';
    let suffix = 2;
    while (usedIds.has(id) || Object.hasOwn(bundle.files, `flows/${id}.json`)) {
      id = `main_${suffix++}`;
    }
    flowFilePath = `flows/${id}.json`;
    flow = { type: 'screenFlow', id, initial: sourceScreenId, screens: [], transitions: [] };
  }

  const eventType: JsonUiEventType = opts?.eventType ?? 'clicked';
  const existingEventsForNode = structuredClone(
    resolveEventsForWiring(sourceEvents, constants, widgetPath),
  );
  const eventSignature = eventListSignature(existingEventsForNode);
  const assertSameEvents = (
    scope: Pick<ManifestScreenScope, 'label' | 'entries' | 'constants'>,
  ) => {
    let scopedEvents = sourceEvents;
    if (templateRef && relativePath) {
      const masters = new Set(
        listScopedTemplateDefinitions(scope, templateRef).map(({ asset }) => asset),
      );
      const [scopedMaster] = masters;
      if (masters.size !== 1 || !scopedMaster) {
        throw new Error(
          `Cannot wire '${widgetPath}': inherited events are ambiguous in ${scope.label}.`,
        );
      }
      const scopedNode = findTemplateWiringNode(
        scopedMaster.node,
        widgetNode,
        relativePath,
        scope.constants,
      );
      if (!scopedNode) {
        throw new Error(
          `Cannot wire '${widgetPath}': the template override target is missing in ${scope.label}.`,
        );
      }
      scopedEvents = overrideEvents ?? scopedNode.events;
    }
    const resolved = resolveEventsForWiring(scopedEvents, scope.constants, widgetPath);
    if (eventListSignature(resolved) !== eventSignature) {
      throw new Error(
        `Cannot wire '${widgetPath}': its events resolve differently across manifest variants (${scope.label}).`,
      );
    }
  };
  const sourceScopes = scopesForAsset(manifestScopes, draft.location);
  for (const scope of sourceScopes) {
    assertSameEvents(scope);
  }
  if (templateRef || JSON.stringify(sourceEvents)?.includes('${constant.')) {
    const coLoadable = new Set(listCoLoadableManifestAssets(bundle, draft.authoredAsset));
    // A variant can change constants for a variant-owned screen at an overlapping canvas size.
    for (const overlap of manifestScopes.filter((scope) => !sourceScopes.includes(scope))) {
      for (const sourceScope of sourceScopes) {
        const additional = overlap.entries.filter(
          ({ asset }) =>
            coLoadable.has(asset) &&
            !sourceScope.assets.includes(asset) &&
            isPropertyMap(asset) &&
            (asset.type === 'constant' || (templateRef && asset.type === 'viewTemplate')),
        );
        if (additional.length === 0) continue;
        const entries = [...sourceScope.entries, ...additional].sort(
          (a, b) => (a.location.variantIndex ?? -1) - (b.location.variantIndex ?? -1),
        );
        const assets = entries.map(({ asset }) => asset);
        assertSameEvents({
          ...sourceScope,
          label: `${sourceScope.label} with ${overlap.label}`,
          entries,
          constants: resolveStudioConstants(assets),
        });
      }
    }
  }
  const normalizedEventType = normalizeSdkEnum(eventType);
  const matchesEventType = (event: JsonUiEventBinding) =>
    typeof event.type === 'string' && normalizeSdkEnum(event.type) === normalizedEventType;
  const actionEventIndex = existingEventsForNode.findIndex((e) => matchesEventType(e) && e.action);
  const eventIndex =
    actionEventIndex >= 0 ? actionEventIndex : existingEventsForNode.findIndex(matchesEventType);
  const existingEvent = existingEventsForNode[eventIndex];

  const validation = listManifestValidationScopes(bundle);
  if (validation.truncated) {
    throw new Error(
      `Cannot wire '${widgetPath}': too many manifest combinations to verify a unique navigation action.`,
    );
  }
  const currentEntries =
    resolution && listManifestAssets(bundle, resolution).filter(({ confirmed }) => confirmed);
  const actionScopes = [
    ...validation.scopes,
    ...(currentEntries && constants
      ? [
          {
            label: 'current canvas',
            entries: currentEntries,
            assets: currentEntries.map(({ asset }) => asset),
            constants,
            variantIndices: currentEntries.flatMap(({ location }) =>
              location.variantIndex === undefined ? [] : [location.variantIndex],
            ),
          },
        ]
      : []),
  ];
  const eventScopes = scopesForAsset(actionScopes, draft.location);
  for (const scope of scopesForAsset(validation.scopes, draft.location)) assertSameEvents(scope);
  if (!validation.exact) {
    const possibleAssets = new Set(listCoLoadableManifestAssets(bundle, draft.authoredAsset));
    // A sampled overlap proves co-loading; a missing sample cannot rule it out.
    // Also reserve actions in potentially co-loaded registrations on their own.
    for (const scope of manifestScopes) {
      if (scope.assets.some((asset) => possibleAssets.has(asset))) {
        eventScopes.push({
          ...scope,
          assets: scope.assets.filter((asset) => possibleAssets.has(asset)),
        });
      }
    }
  }
  const otherWidgetActions = new Set<string>();
  const editedRelativePath = segs.slice(1).join('/');
  for (const { assets, constants } of eventScopes) {
    let skippedEditedEvent = false;
    const { byAction } = collectFlowActionSources(
      assets,
      constants,
      (screen, path, type, action) => {
        const isEditedEvent =
          !skippedEditedEvent &&
          screen === draft.authoredAsset &&
          action === existingEvent?.action?.trim() &&
          typeof type === 'string' &&
          normalizeSdkEnum(resolveStudioString(type, constants) ?? type) === normalizedEventType &&
          path.split('/').slice(2).join('/') === editedRelativePath;
        if (isEditedEvent) skippedEditedEvent = true;
        return isEditedEvent;
      },
      true,
    );
    for (const action of byAction.keys()) otherWidgetActions.add(action);
  }
  for (const [index, event] of existingEventsForNode.entries()) {
    if (index !== eventIndex && event.action?.trim()) otherWidgetActions.add(event.action.trim());
  }

  const transitions = copyEditableFlowTransitions(flow);
  const flowScopes = resolvedFlow
    ? scopesForAsset(manifestScopes, resolvedFlow.location)
    : scopesForNewFlow(flowScope);
  const routeScopes = resolvedFlow
    ? scopesForAsset(actionScopes, resolvedFlow.location)
    : actionScopes.filter(
        ({ variantIndices }) => flowScope === undefined || variantIndices.includes(flowScope),
      );
  if (!validation.exact) {
    const possibleFlows = resolvedFlow
      ? new Set(
          listCoLoadableManifestAssets(
            bundle,
            getStudioAssetAtLocation(bundle, resolvedFlow.location),
          ),
        )
      : undefined;
    for (const scope of manifestScopes) {
      if (!possibleFlows || scope.assets.some((asset) => possibleFlows.has(asset))) {
        routeScopes.push({
          ...scope,
          entries: scope.entries.filter(({ asset }) => !possibleFlows || possibleFlows.has(asset)),
        });
      }
    }
  }
  const matchesSourceTransition = (
    tr: JsonUiScreenFlowTransition,
    action: string,
    scopedConstants: Record<string, unknown> | undefined,
  ) => {
    if (
      !isFlowTransition(tr) ||
      (resolveStudioString(tr.action, scopedConstants) ?? tr.action) !== action
    )
      return false;
    const from = resolveFlowTransitionSources(tr.from, scopedConstants);
    return !!from?.includes(sourceScreenId) && !from.includes('*');
  };
  const findSourceTransition = (action: string) =>
    transitions.findIndex((tr) => matchesSourceTransition(tr, action, constants));
  const registeredRoutes = routeScopes.flatMap(({ entries, constants }) =>
    entries.flatMap(({ asset, location }) => {
      if (!isPropertyMap(asset) || asset.type !== 'screenFlow') return [];
      const flowScreens = resolveFlowScreenIds(asset.screens, constants);
      return (resolveFlowTransitions(asset.transitions, constants) ?? []).flatMap(
        (route, index) => {
          if (!isFlowTransition(route)) return [];
          const action = resolveStudioString(route.action, constants);
          return action
            ? [
                {
                  action,
                  to: resolveStudioString(route.to, constants),
                  from: resolveFlowTransitionSources(route.from, constants),
                  flowScreens,
                  selected: !!resolvedFlow && sameAssetDefinition(location, resolvedFlow.location),
                  index,
                },
              ]
            : [];
        },
      );
    }),
  );
  const routeAppliesToSource = (route: {
    from?: string[];
    flowScreens: string[];
    selected: boolean;
  }) => {
    const from = route.from;
    if (!from || from.length === 0 || from.includes('*')) {
      // Within one flow, an explicit `from: [sourceScreenId]` overrides a wildcard route (emit_flow.py).
      if (route.selected) return false;
      return route.flowScreens.length === 0 || route.flowScreens.includes(sourceScreenId);
    }
    return from.includes(sourceScreenId);
  };
  const retainedDestinationConflict = (action: string) => {
    const editableIndex = findSourceTransition(action);
    return registeredRoutes.find(
      (route) =>
        route.action === action &&
        route.to !== targetScreenId &&
        routeAppliesToSource(route) &&
        !(route.selected && route.index === editableIndex),
    );
  };
  const usedActions = new Set([
    ...otherWidgetActions,
    ...registeredRoutes.map(({ action }) => action),
  ]);
  if (existingEvent?.action?.trim()) usedActions.add(existingEvent.action.trim());

  let actionName = '';
  const explicitAction = typeof opts?.action === 'string' ? opts.action.trim() : '';
  const oldAction = existingEvent?.action?.trim();
  const splitForRoute = !!oldAction && !!retainedDestinationConflict(oldAction);
  if (explicitAction && explicitAction !== oldAction && otherWidgetActions.has(explicitAction)) {
    if (!opts?.disambiguateWidgetAction) {
      throw new Error(
        `Action '${explicitAction}' is already bound to another widget; choose a unique action identifier.`,
      );
    }
    actionName = `${explicitAction}_${segs.at(-1)!.replace(/[^a-zA-Z0-9_]/g, '_')}`;
    let suffix = 2;
    while (usedActions.has(actionName)) actionName = `${explicitAction}_${suffix++}`;
  } else if (explicitAction) {
    const conflict = retainedDestinationConflict(explicitAction);
    if (conflict) {
      throw new Error(
        `Action '${explicitAction}' has a retained route to '${conflict.to ?? 'an unresolved destination'}' and cannot also point to '${targetScreenId}' (E060). Choose a distinct action.`,
      );
    }
    if (otherWidgetActions.has(explicitAction)) {
      throw new Error(
        `Action '${explicitAction}' is already bound to another widget; choose a unique action identifier.`,
      );
    }
    actionName = explicitAction;
  } else {
    actionName = oldAction ?? '';
    if (!actionName || splitForRoute || otherWidgetActions.has(actionName)) {
      const base = `nav_${sourceScreenId}_to_${targetScreenId}`.replace(/[^a-zA-Z0-9_]/g, '_');
      actionName = base;
      let suffix = 2;
      while (usedActions.has(actionName)) {
        actionName = `${base}_${suffix++}`;
      }
    }
  }

  const replacedOldAction =
    existingEvent?.action !== actionName ? existingEvent?.action : undefined;
  if (existingEvent) {
    existingEventsForNode[eventIndex] = { ...existingEvent, action: actionName };
  } else {
    existingEventsForNode.push({ type: eventType, action: actionName });
  }
  const edited =
    overrideKey !== undefined
      ? updateTemplateOverrideOnScreen(draft.bundle, nodePath, overrideKey, {
          events: existingEventsForNode,
        }, resolution)
      : updateNodeInBundle(draft.bundle, widgetPath, (node) => ({
          ...node,
          events: existingEventsForNode,
        }));

  let next = draft.commit(edited);
  if (replacedOldAction && !splitForRoute) {
    const renamed = syncActionRenameInFlows(
      next,
      replacedOldAction,
      actionName,
      sourceScreenId,
      resolution,
      {
        wiring: { selectedFlow: resolvedFlow?.location },
      },
    );
    next = renamed.bundle;
    if (
      renamed.updatedTransitions > 0 &&
      routeScopes.some(({ entries, constants }) =>
        entries.some(({ asset, location }) => {
          if (
            !isPropertyMap(asset) ||
            asset.type !== 'screenFlow' ||
            (resolvedFlow && sameAssetDefinition(location, resolvedFlow.location))
          )
            return false;
          const updated = getStudioAssetAtLocation(next, location);
          if (!isPropertyMap(updated)) return false;
          const updatedScreens = resolveFlowScreenIds(updated.screens, constants);
          return (resolveFlowTransitions(updated.transitions, constants) ?? []).some((tr) => {
            if (
              !isFlowTransition(tr) ||
              resolveStudioString(tr.action, constants) !== actionName ||
              resolveStudioString(tr.to, constants) === targetScreenId
            ) {
              return false;
            }
            const from = resolveFlowTransitionSources(tr.from, constants);
            return routeAppliesToSource({ from, flowScreens: updatedScreens, selected: false });
          });
        }),
      )
    ) {
      throw new Error(
        `Action '${actionName}' would point to different destinations in a co-loaded screenFlow (E060). Choose a distinct action or edit the related route first.`,
      );
    }
  }
  const existingTrIdx = findSourceTransition(actionName);
  if (
    existingTrIdx < 0 ||
    resolveStudioString(transitions[existingTrIdx].to, constants) !== targetScreenId
  ) {
    const oldActionTrIdx =
      existingTrIdx < 0 &&
      replacedOldAction &&
      (!splitForRoute || explicitAction !== '') &&
      !otherWidgetActions.has(replacedOldAction)
        ? findSourceTransition(replacedOldAction)
        : -1;
    const replaceIdx = existingTrIdx >= 0 ? existingTrIdx : oldActionTrIdx;
    const replaced = transitions[replaceIdx];
    const resolvedSources = resolveFlowTransitionSources(replaced?.from, constants) ?? [];
    const remainingSources = (
      Array.isArray(replaced?.from) ? replaced.from : resolvedSources
    ).filter((_, index) => resolvedSources[index] !== sourceScreenId);
    if (
      replaced &&
      flowScopes.some(({ constants }) => {
        if (
          !matchesSourceTransition(
            replaced,
            existingTrIdx >= 0 ? actionName : replacedOldAction!,
            constants,
          )
        ) {
          return true;
        }
        const otherSources = resolveFlowTransitionSources(replaced.from, constants)?.filter(
          (id) => id !== sourceScreenId,
        );
        const remaining = resolveFlowTransitionSources(remainingSources, constants);
        return (
          !otherSources ||
          !remaining ||
          otherSources.length !== remaining.length ||
          otherSources.some((id, index) => id !== remaining[index])
        );
      })
    ) {
      throw new Error(
        `Cannot rewire '${sourceScreenId}' in screenFlow '${flow.id}': the existing route resolves differently across variants.`,
      );
    }
    if (
      flowScopes.some(({ constants }) =>
        transitions.some(
          (tr, index) => index !== replaceIdx && matchesSourceTransition(tr, actionName, constants),
        ),
      )
    ) {
      throw new Error(
        `Cannot wire '${sourceScreenId}' in screenFlow '${flow.id}': action '${actionName}' already has a route in another variant.`,
      );
    }
    const previousDestination = replaced && resolveStudioString(replaced.to, constants);
    if (
      replacedOldAction &&
      replaced &&
      previousDestination !== targetScreenId &&
      flowScopes.some(
        ({ constants }) => resolveStudioString(replaced.to, constants) !== previousDestination,
      )
    ) {
      throw new Error(
        `Cannot rewire '${sourceScreenId}' in screenFlow '${flow.id}': the destination varies across variants.`,
      );
    }
    const transition = {
      from: [sourceScreenId],
      action: actionName,
      to: replaced && previousDestination === targetScreenId ? replaced.to : targetScreenId,
    };
    if (replaced && remainingSources.length) {
      transitions[replaceIdx] = { ...replaced, from: remainingSources };
      transitions.push(transition);
    } else if (replaced) {
      transitions[replaceIdx] = transition;
    } else {
      transitions.push(transition);
    }
  }
  const nextFlow = {
    ...flow,
    screens: enrollScreenFlowMembers(flow, [sourceScreenId, targetScreenId], flowScopes),
    transitions,
  };
  if (resolvedFlow) {
    next = replaceResolvedStudioAsset(next, resolvedFlow, nextFlow);
  } else if (flowFilePath) {
    next.files[flowFilePath] = nextFlow;
    ensureRootAssetRegistered(next.files, flowFilePath, false, flowScope);
  }
  return { bundle: next, action: actionName, flowFilePath };
}

export interface ProjectBindingEntry {
  screenId: string;
  nodePath: string;
  nodeId: string;
  nodeType: string;
  fieldPath: string;
  storeKey: string;
  defaultValue: string;
}

export function getDropdownDefaultSelectedIndex(
  bundle: JsonUiPackageBundle,
  nodePath: string,
  resolution: CanvasResolution,
  resolvedDocument?: StudioVisualDocument,
): number | undefined {
  const constants = resolvedDocument?.constants ?? getStudioConstants(bundle, resolution);
  const node = findExpandedNodeInBundle(bundle, nodePath, resolution, constants);
  if (node?.type !== 'dropdown') return undefined;
  const rawProps = Object.hasOwn(node, 'dropdown_props') ? node.dropdown_props : node.dropdownProps;
  if (rawProps === undefined) return 0;
  const props = resolveStudioConstant(rawProps, constants);
  if (!isPropertyMap(props)) return undefined;
  const rawIndex = Object.hasOwn(props, 'selected_index')
    ? props.selected_index
    : props.selectedIndex;
  if (rawIndex === undefined) return 0;
  const index = resolveStudioValue(rawIndex, constants, resolution);
  return typeof index === 'number' && Number.isInteger(index) ? index : undefined;
}

function readNodeDefaultValueForBindingField(
  node: JsonUiNode,
  fieldPath: string,
  constants: Record<string, unknown> | undefined,
  resolution?: CanvasResolution,
): string {
  const parts = fieldPath.split('.');
  let cur: unknown = node;
  for (const part of parts) {
    if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
      cur = resolveStudioValue((cur as Record<string, unknown>)[part], constants, resolution);
      if (cur === undefined || cur === null) return localize('(未设默认值)', '(No default)');
    } else {
      if (fieldPath === 'dropdownProps.options') return '[]';
      if (fieldPath === 'dropdownProps.selectedIndex') return '0';
      return localize('(未设默认值)', '(No default)');
    }
  }
  if (fieldPath === 'dropdownProps.options') {
    if (!Array.isArray(cur)) return localize('(未设默认值)', '(No default)');
    const options = cur.map((option) => {
      if (typeof option !== 'string') return undefined;
      return option.startsWith('${') && option.endsWith('}')
        ? resolveStudioString(option, constants, resolution)
        : option;
    });
    return options.every((option) => option !== undefined)
      ? JSON.stringify(options)
      : localize('(未设默认值)', '(No default)');
  }
  return String(cur);
}

function collectAuthoredBindings(
  assets: Iterable<unknown>,
  constants: Record<string, unknown> | undefined,
  includeAlternativeTemplates = false,
  resolution?: CanvasResolution,
): ProjectBindingEntry[] {
  const entries: ProjectBindingEntry[] = [];
  const tplById = new Map<string, JsonUiNode[]>();
  const screens: JsonUiScreenAsset[] = [];
  for (const raw of new Set(assets)) {
    if (!isPropertyMap(raw) || typeof raw.id !== 'string') continue;
    const id = resolveStudioString(raw.id, constants, resolution);
    if (!id) continue;
    if (raw.type === 'viewScreen') {
      const screen = raw as unknown as JsonUiScreenAsset;
      screens.push(screen.id === id ? screen : { ...screen, id });
    } else if (raw.type === 'viewTemplate' && raw.node) {
      const definitions = includeAlternativeTemplates ? (tplById.get(id) ?? []) : [];
      definitions.push((raw as unknown as JsonUiTemplateAsset).node);
      tplById.set(id, definitions);
    }
  }
  for (const screen of screens) {
    visitExpandedScreenNodes(
      screen,
      (id) => tplById.get(id),
      (node, nodePath) => {
        const bindings = resolveStudioConstant(node.bindings, constants);
        if (!isPropertyMap(bindings)) return;
        for (const [fieldPath, rawStoreKey] of Object.entries(bindings)) {
          const rawKey = String(rawStoreKey || '').trim();
          const storeKey = (resolveStudioString(rawKey, constants, resolution) ?? rawKey).trim();
          if (!storeKey) continue;
          entries.push({
            screenId: screen.id,
            nodePath,
            nodeId: node.id || node.type,
            nodeType: node.type,
            fieldPath,
            storeKey,
            defaultValue: readNodeDefaultValueForBindingField(
              node,
              fieldPath,
              constants,
              resolution,
            ),
          });
        }
      },
      constants,
      undefined,
      resolution,
    );
  }
  return entries;
}

export function listAllBindingsInBundle(
  bundle: JsonUiPackageBundle,
  resolution?: CanvasResolution,
  resolvedDocument?: StudioVisualDocument,
): ProjectBindingEntry[] {
  const registrations = resolution ? listManifestAssets(bundle, resolution) : [];
  const hasUnresolved = hasUnresolvedBindingAssets(registrations);
  // Retain possible definitions for offline inspection and for matching authored defaults.
  const assets = !resolution
    ? listAuthoredBundleAssets(bundle)
    : hasUnresolved
      ? registrations.map(({ asset }) => asset)
      : [
          ...listResolvedStudioAssets(bundle, 'viewTemplate', resolution),
          ...listResolvedStudioAssets(bundle, 'viewScreen', resolution),
        ].map(({ asset }) => asset);
  const constants =
    resolvedDocument?.constants ??
    (resolution ? getStudioConstants(bundle, resolution) : undefined);
  const entries = collectAuthoredBindings(assets, constants, hasUnresolved, resolution);
  if (hasUnresolved || resolvedDocument) {
    const byLocationAndKey = new Map<string, ProjectBindingEntry>();
    const expressionDefaults = new Map<string, Set<string>>();
    for (const entry of entries) {
      const key = JSON.stringify([entry.nodePath, entry.fieldPath, entry.storeKey]);
      const previous = byLocationAndKey.get(key);
      if (!previous) {
        byLocationAndKey.set(key, entry);
      } else if (previous.defaultValue !== entry.defaultValue) {
        byLocationAndKey.set(key, {
          ...previous,
          defaultValue: localize('(未设默认值)', '(No default)'),
        });
      }
      if (entry.storeKey.includes('${')) {
        const location = JSON.stringify([entry.nodePath, entry.fieldPath]);
        const defaults = expressionDefaults.get(location) ?? new Set();
        defaults.add(entry.defaultValue);
        expressionDefaults.set(location, defaults);
      }
    }
    if (!resolvedDocument) return [...byLocationAndKey.values()];
    return resolvedDocument.nodes.flatMap((node) =>
      Object.entries(node.bindings ?? {}).map(([fieldPath, storeKey]) => {
        const key = JSON.stringify([node.path, fieldPath, storeKey]);
        const defaults = expressionDefaults.get(JSON.stringify([node.path, fieldPath]));
        return {
          screenId: node.screenId,
          nodePath: node.path,
          nodeId: node.id,
          nodeType:
            node.type === 'Screen'
              ? 'viewScreen'
              : node.type.charAt(0).toLowerCase() + node.type.slice(1),
          fieldPath,
          storeKey,
          defaultValue:
            byLocationAndKey.get(key)?.defaultValue ??
            (defaults?.size === 1 ? defaults.values().next().value : undefined) ??
            localize('(未设默认值)', '(No default)'),
        };
      }),
    );
  }
  return entries;
}

export function syncActionRenameInFlows(
  bundle: JsonUiPackageBundle,
  oldAction: string,
  newAction: string,
  screenId?: string,
  resolution?: CanvasResolution,
  options?: { wiring: { selectedFlow?: AssetLocation } },
): { bundle: JsonUiPackageBundle; updatedTransitions: number } {
  return syncActionRenamesInFlows(
    bundle,
    [{ oldAction, newAction, screenId }],
    resolution,
    options,
  );
}

/**
 * Rename an animation ID on `targetNodePath` and update every `startAnimation` / `stopAnimation`
 * effect in the same screen (across `children`, `slots`, and `templateRef.overrides[].events`)
 * that targets it (both `target: 'self'` on the same node and explicit `target: targetNodePath`).
 * Refuses empty or duplicate target IDs and never trusts a mismatched `animIndex`.
 */
export function renameAnimationIdInBundle(
  bundle: JsonUiPackageBundle,
  targetNodePath: string,
  oldId: string,
  newId: string,
  animIndex?: number,
  resolution?: CanvasResolution,
): { bundle: JsonUiPackageBundle; renamed: boolean; updatedEffects: number; error?: string } {
  const trimmedOld = oldId.trim();
  const trimmedNew = newId.trim();
  if (!trimmedNew) {
    return {
      bundle,
      renamed: false,
      updatedEffects: 0,
      error: 'Animation ID must not be empty.',
    };
  }
  if (trimmedOld === trimmedNew) {
    return { bundle, renamed: false, updatedEffects: 0 };
  }
  const screenId = targetNodePath.split('/').filter(Boolean)[0];
  if (!screenId) {
    return { bundle, renamed: false, updatedEffects: 0 };
  }

  let updatedEffects = 0;
  let renamed = false;
  let renameError: string | undefined;

  const renameInAnimationList = (
    list: JsonUiAnimation[] | undefined,
  ): JsonUiAnimation[] | undefined => {
    if (!Array.isArray(list)) return list;
    let idx = -1;
    if (
      animIndex !== undefined &&
      animIndex >= 0 &&
      animIndex < list.length &&
      (list[animIndex]?.id ?? '').trim() === trimmedOld
    ) {
      idx = animIndex;
    } else {
      idx = list.findIndex((a) => (a.id ?? '').trim() === trimmedOld);
    }
    if (idx < 0) return list;
    const duplicate = list.some(
      (a, i) => i !== idx && (a.id ?? '').trim() === trimmedNew,
    );
    if (duplicate) {
      renameError = `Animation ID "${trimmedNew}" already exists on ${targetNodePath}.`;
      return list;
    }
    const nextAnims = [...list];
    nextAnims[idx] = { ...nextAnims[idx], id: trimmedNew };
    renamed = true;
    return nextAnims;
  };

  const rewriteEffects = (events: JsonUiEventBinding[] | undefined, ownerPath: string) => {
    if (!Array.isArray(events) || !trimmedOld) return events;
    let changed = false;
    const nextEvents = events.map((ev) => {
      if (!Array.isArray(ev.effects)) return ev;
      let effChanged = false;
      const nextEffects = ev.effects.map((eff) => {
        if (
          (eff.type === 'startAnimation' || eff.type === 'stopAnimation') &&
          (eff.animationId ?? '').trim() === trimmedOld &&
          (eff.target === targetNodePath ||
            (ownerPath === targetNodePath && (!eff.target || eff.target === 'self')))
        ) {
          effChanged = true;
          updatedEffects += 1;
          return { ...eff, animationId: trimmedNew };
        }
        return eff;
      });
      if (!effChanged) return ev;
      changed = true;
      return { ...ev, effects: nextEffects };
    });
    return changed ? nextEvents : events;
  };

  const rewriteOverridesMap = (
    overridesObj: Record<string, unknown>,
    currentPath: string,
  ): { next: Record<string, unknown>; changed: boolean } => {
    let overridesChanged = false;
    const nextOverrides: Record<string, unknown> = { ...overridesObj };
    for (const [key, rawOv] of Object.entries(overridesObj)) {
      if (!rawOv || typeof rawOv !== 'object' || Array.isArray(rawOv)) continue;
      const ov = rawOv as Record<string, unknown>;
      const cleanKey = key.replace(/^\/+|\/+$/g, '');
      const ownerPath = !cleanKey || cleanKey === '.' ? currentPath : `${currentPath}/${cleanKey}`;
      let ovChanged = false;
      let nextOv = ov;
      if (ownerPath === targetNodePath && Array.isArray(ov.animations)) {
        const nextAnims = renameInAnimationList(ov.animations as JsonUiAnimation[]);
        if (nextAnims !== ov.animations) {
          nextOv = { ...nextOv, animations: nextAnims };
          ovChanged = true;
        }
      }
      if (Array.isArray(ov.events)) {
        const updatedOvEvents = rewriteEffects(ov.events as JsonUiEventBinding[], ownerPath);
        if (updatedOvEvents !== ov.events) {
          nextOv = { ...nextOv, events: updatedOvEvents };
          ovChanged = true;
        }
      }
      if (Array.isArray(ov.children)) {
        let ovChildChanged = false;
        const mappedChildren = (ov.children as JsonUiNode[]).map((ch) => {
          const childPath = `${ownerPath}/${ch.id || ''}`;
          const updatedChild = walk(ch, childPath);
          if (updatedChild !== ch) ovChildChanged = true;
          return updatedChild;
        });
        if (ovChildChanged) {
          nextOv = { ...nextOv, children: mappedChildren };
          ovChanged = true;
        }
      }
      if (ovChanged) {
        nextOverrides[key] = nextOv;
        overridesChanged = true;
      }
    }
    return { next: nextOverrides, changed: overridesChanged };
  };

  const walk = (node: JsonUiNode, currentPath: string): JsonUiNode => {
    let nextNode = node;
    if (currentPath === targetNodePath && Array.isArray(node.animations)) {
      const nextAnims = renameInAnimationList(node.animations);
      if (nextAnims !== node.animations) {
        nextNode = { ...nextNode, animations: nextAnims };
      }
    }
    const nextEvents = rewriteEffects(nextNode.events, currentPath);
    if (nextEvents !== nextNode.events) {
      nextNode = { ...nextNode, events: nextEvents };
    }
    if (nextNode.overrides && typeof nextNode.overrides === 'object') {
      const res = rewriteOverridesMap(
        nextNode.overrides as Record<string, unknown>,
        currentPath,
      );
      if (res.changed) {
        nextNode = { ...nextNode, overrides: res.next as JsonUiNode['overrides'] };
      }
    }
    const tplRefObj = nextNode.templateRef as
      | {
          slots?: Record<string, JsonUiNode[]>;
          overrides?: Record<string, unknown>;
          [k: string]: unknown;
        }
      | undefined;
    if (tplRefObj?.overrides && typeof tplRefObj.overrides === 'object') {
      const res = rewriteOverridesMap(tplRefObj.overrides, currentPath);
      if (res.changed) {
        nextNode = {
          ...nextNode,
          templateRef: { ...tplRefObj, overrides: res.next },
        } as JsonUiNode;
      }
    }
    if (Array.isArray(nextNode.children)) {
      let childChanged = false;
      const nextChildren = nextNode.children.map((ch) => {
        const childPath = `${currentPath}/${ch.id || ''}`;
        const updatedChild = walk(ch, childPath);
        if (updatedChild !== ch) childChanged = true;
        return updatedChild;
      });
      if (childChanged) {
        nextNode = { ...nextNode, children: nextChildren };
      }
    }
    if (nextNode.slots && typeof nextNode.slots === 'object') {
      let slotsChanged = false;
      const nextSlots: Record<string, JsonUiNode[]> = { ...nextNode.slots };
      for (const [slotName, slotItems] of Object.entries(nextNode.slots)) {
        if (!Array.isArray(slotItems)) continue;
        let itemChanged = false;
        const mapped = slotItems.map((ch) => {
          const childPath = `${currentPath}/${ch.id || ''}`;
          const updatedChild = walk(ch, childPath);
          if (updatedChild !== ch) itemChanged = true;
          return updatedChild;
        });
        if (itemChanged) {
          nextSlots[slotName] = mapped;
          slotsChanged = true;
        }
      }
      if (slotsChanged) {
        nextNode = { ...nextNode, slots: nextSlots };
      }
    }
    const currentTplRef = nextNode.templateRef as
      | { slots?: Record<string, JsonUiNode[]>; [k: string]: unknown }
      | undefined;
    if (currentTplRef?.slots && typeof currentTplRef.slots === 'object') {
      let tplSlotsChanged = false;
      const nextTplSlots: Record<string, JsonUiNode[]> = { ...currentTplRef.slots };
      for (const [slotName, slotItems] of Object.entries(currentTplRef.slots)) {
        if (!Array.isArray(slotItems)) continue;
        let itemChanged = false;
        const mapped = slotItems.map((ch) => {
          const childPath = `${currentPath}/${ch.id || ''}`;
          const updatedChild = walk(ch, childPath);
          if (updatedChild !== ch) itemChanged = true;
          return updatedChild;
        });
        if (itemChanged) {
          nextTplSlots[slotName] = mapped;
          tplSlotsChanged = true;
        }
      }
      if (tplSlotsChanged) {
        nextNode = {
          ...nextNode,
          templateRef: { ...currentTplRef, slots: nextTplSlots },
        } as JsonUiNode;
      }
    }
    return nextNode;
  };

  const draft = screenDraftForEdit(bundle, screenId, resolution);
  const edited = updateNodeInBundle(draft.bundle, `/${screenId}`, (root) => walk(root, `/${screenId}`));
  if (renameError) {
    return { bundle, renamed: false, updatedEffects: 0, error: renameError };
  }

  if (!renamed) {
    return {
      bundle,
      renamed: false,
      updatedEffects: 0,
      error: `Animation "${trimmedOld}" on ${targetNodePath} was not found on the screen node (if inherited from a template master, edit the master template or detach the instance first).`,
    };
  }

  return { bundle: draft.commit(edited), renamed: true, updatedEffects };
}

/**
 * Detach a `templateRef` instance into standalone nodes (expanding its `slots` and merging
 * `overrides` in runtime order, and recursively detaching any nested `templateRef` along
 * `relativeTargetPath`) and remove `bindingField` from the target node in one atomic
 * JSON UI 0.1.1-valid transform. Throws a clear error if the instance, master template,
 * or target node cannot be resolved so callers never experience silent no-ops.
 */
export function detachTemplateAndUnbindInBundle(
  bundle: JsonUiPackageBundle,
  instancePath: string,
  relativeTargetPath: string,
  bindingField: string,
  resolution?: CanvasResolution,
): JsonUiPackageBundle {
  return detachTemplateWithPaths(bundle, instancePath, resolution, {
    path: relativeTargetPath,
    field: bindingField,
  }).bundle;
}

type FlowActionRename = {
  oldAction: string;
  newAction: string;
  screenId?: string;
  event?: { relativePath: string; type: JsonUiEventType };
};

export function syncActionRenamesInFlows(
  bundle: JsonUiPackageBundle,
  actionRenames: readonly FlowActionRename[],
  resolution?: CanvasResolution,
  options?: { wiring: { selectedFlow?: AssetLocation } },
): { bundle: JsonUiPackageBundle; updatedTransitions: number } {
  const sourcesById = new Map<string, JsonUiScreenAsset | undefined>();
  const renames = actionRenames.flatMap(({ oldAction, newAction, screenId, event }) => {
    const oldName = oldAction.trim();
    const newName = newAction.trim();
    if (!oldName || !newName || oldName === newName) return [];
    let source: JsonUiScreenAsset | undefined;
    if (screenId) {
      if (!sourcesById.has(screenId)) {
        const screen = resolveStudioAsset(bundle, 'viewScreen', screenId, resolution);
        sourcesById.set(
          screenId,
          screen && (getStudioAssetAtLocation(bundle, screen.location) as JsonUiScreenAsset),
        );
      }
      source = sourcesById.get(screenId);
      if (!source) return [];
    }
    return [{ oldName, newName, source, event }];
  });
  if (renames.length === 0) return { bundle, updatedTransitions: 0 };
  const hasScreenSource = renames.some(({ source }) => source !== undefined);
  const flows = listAuthoredScreenFlowsInBundle(bundle, hasScreenSource ? undefined : resolution);
  if (flows.length === 0) return { bundle, updatedTransitions: 0 };

  const validation = listManifestValidationScopes(bundle);
  const manifestScopes = (
    validation.truncated ? listManifestScopes(bundle) : validation.scopes
  ).map(({ entries, assets, constants }) => ({
    entries,
    assets,
    constants,
  }));
  if (resolution) {
    const entries = listManifestAssets(bundle, resolution).filter(({ confirmed }) => confirmed);
    const assets = entries.map(({ asset }) => asset);
    manifestScopes.push({ entries, assets, constants: resolveStudioConstants(assets, resolution) });
  }
  const scopes = manifestScopes.map(({ entries, assets, constants }) => {
    const scopedRenames = renames.map((rename) => {
      const { source, event } = rename;
      const loadsEditedScreen = source !== undefined && assets.includes(source);
      const editedId = loadsEditedScreen ? resolveStudioString(source.id, constants) : undefined;
      const oldAction = resolveStudioString(rename.oldName, constants)?.trim() ?? '';
      const newAction = resolveStudioString(rename.newName, constants)?.trim() ?? '';
      const eventPath =
        event && editedId
          ? `/${[
              editedId,
              ...event.relativePath
                .split('/')
                .filter(Boolean)
                .map((id) => resolveStudioString(id, constants) ?? id),
            ].join('/')}`
          : undefined;
      return { rename, loadsEditedScreen, editedId, oldAction, newAction, eventPath };
    });
    const sources = hasScreenSource
      ? collectFlowActionSources(assets, constants, (screen, path, type, action) =>
          // A renamed event may now emit another route's original action.
          scopedRenames.some(
            ({ rename, eventPath, oldAction, newAction }) =>
              rename.source === screen &&
              path === eventPath &&
              type === rename.event?.type &&
              oldAction !== '' &&
              action !== oldAction &&
              action === newAction,
          ),
        )
      : undefined;
    return { entries, constants, scopedRenames, sources };
  });
  const wiring = options?.wiring;
  const wiringRename = wiring && renames[0];
  if (
    wiringRename &&
    scopes.some(
      ({ scopedRenames: [{ editedId }], sources }) =>
        editedId &&
        [...(sources?.byAction.get(wiringRename.newName) ?? [])].some((id) => id !== editedId),
    )
  ) {
    throw new Error(
      `Action '${wiringRename.newName}' is already bound to another screen in a manifest variant.`,
    );
  }

  let next = bundle;
  let updatedTransitions = 0;
  for (const entry of flows) {
    const { flow } = entry;
    if (wiring?.selectedFlow && sameAssetDefinition(entry.location, wiring.selectedFlow)) continue;
    const flowScopes = scopesForAsset(scopes, entry.location);
    const unsafeRename = ({ oldName, newName }: (typeof renames)[number]) =>
      new Error(
        `Cannot rename '${oldName}' to '${newName}' safely in screenFlow '${flow.id}' across variants. Edit the affected route explicitly first.`,
      );
    const transitions = flow.transitions;
    if (
      wiringRename &&
      transitions !== undefined &&
      flowScopes.some(({ scopedRenames: [{ loadsEditedScreen, editedId }], constants }) => {
        if (!loadsEditedScreen) return false;
        const members = resolveFlowTransitionSources(flow.screens, constants);
        if (!editedId || !members) return true;
        return (
          members.includes(editedId) &&
          (!Array.isArray(transitions) ||
            transitions.some(
              (transition) =>
                !isFlowTransition(transition) ||
                resolveStudioString(transition.action, constants) === undefined ||
                resolveFlowTransitionSources(transition.from, constants) === undefined,
            ))
        );
      })
    ) {
      throw unsafeRename(wiringRename);
    }
    const editScopes = flowScopes.length || hasScreenSource ? flowScopes : [scopes[0]];
    if (!wiringRename) {
      const referencedRows = Array.isArray(transitions)
        ? transitions.filter((row) => typeof row === 'string')
        : transitions;
      if (
        typeof referencedRows === 'string' ||
        (Array.isArray(referencedRows) && referencedRows.length > 0)
      ) {
        for (const { constants, scopedRenames } of editScopes) {
          const members = resolveFlowTransitionSources(flow.screens, constants);
          const rows = resolveFlowTransitions(referencedRows, constants);
          for (const { rename, loadsEditedScreen, editedId, oldAction } of scopedRenames) {
            if (
              rename.source &&
              (!loadsEditedScreen || (editedId && members && !members.includes(editedId)))
            )
              continue;
            const affectsReferencedRoute =
              validation.truncated ||
              !rows ||
              rows.some((row) => {
                if (!isPropertyMap(row)) return true;
                const from = resolveFlowTransitionSources(row.from, constants);
                if (editedId && from?.length && !from.includes(editedId) && !from.includes('*'))
                  return false;
                const action =
                  typeof row.action === 'string' &&
                  resolveStudioString(row.action, constants)?.trim();
                return !action || !oldAction || action === oldAction;
              });
            if (affectsReferencedRoute) {
              throw new Error(
                `Cannot rename '${rename.oldName}' to '${rename.newName}' in screenFlow '${flow.id}': a constant-backed transition may use the original action. Edit the route constant with upsert_tokens or make the transition explicit before renaming.`,
              );
            }
          }
        }
      }
    }
    if (!Array.isArray(transitions)) continue;
    const matchesSource = (
      transition: JsonUiScreenFlowTransition,
      id: string,
      constants: Record<string, unknown>,
    ) => {
      const from = resolveFlowTransitionSources(transition.from, constants);
      return (
        from !== undefined &&
        (from.length === 0 || from.includes(id)) &&
        resolveFlowScreenIds(flow.screens, constants).includes(id)
      );
    };
    let changed = false;
    // Match every rename against the original transitions. Newly generated routes never reenter the scan.
    const nextTransitions = transitions.flatMap((tr) => {
      if (!isFlowTransition(tr)) return [tr];
      const matchesAction = (constants: Record<string, unknown>, oldAction: string) =>
        oldAction !== '' && resolveStudioString(tr.action, constants)?.trim() === oldAction;
      const matches = new Set(
        editScopes.flatMap(({ constants, scopedRenames }) =>
          scopedRenames.flatMap(({ rename, oldAction, editedId }) =>
            matchesAction(constants, oldAction) &&
            (!rename.source || (editedId && matchesSource(tr, editedId, constants)))
              ? [rename]
              : [],
          ),
        ),
      );
      if (matches.size === 0) return [tr];
      if (
        wiringRename &&
        flowScopes.some((scope) => {
          const {
            constants,
            scopedRenames: [{ editedId, oldAction }],
          } = scope;
          const from = resolveFlowTransitionSources(tr.from, constants);
          // A wildcard, a shared source list, or an existing destination for the new action
          // needs an explicit edit so rewiring one widget cannot change unrelated routes.
          return (
            !editedId ||
            !matchesAction(constants, oldAction) ||
            from?.length !== 1 ||
            !matchesSource(tr, editedId, constants) ||
            transitions.some(
              (other) =>
                other !== tr &&
                isFlowTransition(other) &&
                resolveStudioString(other.action, constants) === wiringRename.newName &&
                matchesSource(other, editedId, constants),
            )
          );
        })
      ) {
        throw unsafeRename(wiringRename);
      }
      // Keep the original route if it serves another emitter or resolves differently elsewhere.
      const keepOld = flowScopes.some(({ constants, scopedRenames, sources }) => {
        const matched = scopedRenames.find(
          ({ rename, oldAction }) => matches.has(rename) && matchesAction(constants, oldAction),
        );
        if (!matched) return true;
        const emitters = sources?.byAction.get(matched.oldAction) ?? [];
        return [...emitters, ...(sources?.unresolved ?? [])].some((id) =>
          matchesSource(tr, id, constants),
        );
      });
      const replacements = new Map<string, { oldName: string; sourceIds: Set<string> }>();
      for (const { oldName, newName, source } of matches) {
        const replacement = replacements.get(newName) ?? { oldName, sourceIds: new Set<string>() };
        if (source) replacement.sourceIds.add(source.id);
        replacements.set(newName, replacement);
      }
      const renamedRoutes = [...replacements].map(([action, { oldName, sourceIds }]) => {
        const renamed = { ...tr, action };
        if (
          (keepOld || replacements.size > 1) &&
          sourceIds.size > 0 &&
          flowScopes.every(({ constants }) =>
            [...sourceIds].every((authoredId) => {
              const id = resolveStudioString(authoredId, constants);
              return id && matchesSource(tr, id, constants);
            }),
          )
        ) {
          renamed.from = [...sourceIds];
        }
        if (
          keepOld &&
          flowScopes.some(({ constants }) => {
            const action = resolveStudioString(renamed.action, constants);
            if (action === undefined || action !== resolveStudioString(tr.action, constants)) {
              return false;
            }
            const from = resolveFlowTransitionSources(tr.from, constants);
            const renamedFrom = resolveFlowTransitionSources(renamed.from, constants);
            return (
              !from ||
              !renamedFrom ||
              (from.length === 0 && renamedFrom.length === 0) ||
              renamedFrom.some((id) => from.includes(id))
            );
          })
        ) {
          throw new Error(
            `Cannot rename '${oldName}' to '${action}' in screenFlow '${flow.id}': it would duplicate a transition in another variant.`,
          );
        }
        return renamed;
      });
      changed = true;
      updatedTransitions++;
      return keepOld ? [tr, ...renamedRoutes] : renamedRoutes;
    });
    if (changed) {
      next = replaceScreenFlowInBundle(next, entry, { ...flow, transitions: nextTransitions });
    }
  }
  return { bundle: next, updatedTransitions };
}

function collectFlowActionSources(
  assets: readonly unknown[],
  constants: Record<string, unknown>,
  ignoreEvent?: (screen: JsonUiScreenAsset, path: string, type: unknown, action: string) => boolean,
  includeTemplateMasters = false,
) {
  const templates = new Map<string, JsonUiNode[]>();
  const interactions = new Map<string, { events?: unknown }>();
  const screens: Array<{ asset: JsonUiScreenAsset; id: string }> = [];
  for (const asset of new Set(assets)) {
    const entry = asset as
      | JsonUiScreenAsset
      | JsonUiTemplateAsset
      | { type: 'interactionTemplate'; id: string; events?: unknown }
      | undefined;
    if (typeof entry?.id !== 'string') continue;
    const id = resolveStudioString(entry.id, constants);
    if (!id) continue;
    if (entry.type === 'viewTemplate' && entry.node) {
      const node = resolveStudioConstant(entry.node, constants);
      if (isPropertyMap(node)) {
        templates.set(id, [node as JsonUiNode]);
        if (includeTemplateMasters) {
          screens.push({ asset: { type: 'viewScreen', id, node: node as JsonUiNode }, id });
        }
      }
    }
    if (entry.type === 'interactionTemplate') interactions.set(id, entry);
    if (entry.type === 'viewScreen') screens.push({ asset: entry, id });
  }

  const byAction = new Map<string, Set<string>>();
  const unresolved = new Set<string>();
  for (const { asset, id: screenId } of screens) {
    const collectEvents = (authored: unknown, path?: string) => {
      if (authored === undefined) return;
      const events = resolveStudioConstant(authored, constants);
      if (!Array.isArray(events)) {
        unresolved.add(screenId);
        return;
      }
      for (const raw of events) {
        const event = resolveStudioConstant(raw, constants);
        if (!isPropertyMap(event)) {
          unresolved.add(screenId);
          continue;
        }
        if (!Object.hasOwn(event, 'action')) continue;
        const action =
          typeof event.action === 'string'
            ? resolveStudioString(event.action, constants)?.trim()
            : undefined;
        if (action === undefined) unresolved.add(screenId);
        else if (action && (!path || !ignoreEvent?.(asset, path, event.type, action))) {
          const sources = byAction.get(action) ?? new Set<string>();
          sources.add(screenId);
          byAction.set(action, sources);
        }
      }
    };
    visitExpandedScreenNodes(
      asset.id === screenId ? asset : { ...asset, id: screenId },
      (id) => templates.get(id),
      (node, path) => {
        collectEvents(node.events, path);
        // Use the effective node after template overrides. The exact camelCase key takes precedence.
        const refField = node.interactionRefs !== undefined
          ? 'interactionRefs'
          : 'interaction_refs';
        if (!Object.hasOwn(node, refField)) return;
        const refs = resolveStudioConstant(node[refField], constants);
        if (!Array.isArray(refs)) {
          unresolved.add(screenId);
          return;
        }
        // The parser prepends template events to the node's own event list.
        for (const ref of refs) {
          const id = typeof ref === 'string' ? resolveStudioString(ref, constants) : undefined;
          const interaction = id === undefined ? undefined : interactions.get(id);
          if (interaction) collectEvents(interaction.events);
          else unresolved.add(screenId);
        }
      },
      constants,
    );
  }
  return { byAction, unresolved };
}

export function cleanupOrphanedFlowTransitions(
  bundle: JsonUiPackageBundle,
  resolution?: CanvasResolution,
  beforeRemoval?: JsonUiPackageBundle,
): {
  bundle: JsonUiPackageBundle;
  removedCount: number;
} {
  const entries = listAuthoredScreenFlowsInBundle(bundle, resolution);
  if (entries.length === 0) return { bundle, removedCount: 0 };
  const indexScopes = (source: JsonUiPackageBundle) =>
    getManifestScreenScopes(source).map((scope) => ({
      ...scope,
      sources: collectFlowActionSources(scope.assets, scope.constants),
    }));
  const scopes = indexScopes(bundle);
  const previousScopes = beforeRemoval && indexScopes(beforeRemoval);
  const matchesSource = (screens: Iterable<string>, from: string[]) => {
    for (const id of screens) {
      if (!from.length || from.includes('*') || from.includes(id)) return true;
    }
    return false;
  };
  let next = bundle;
  let removedCount = 0;

  for (const entry of entries) {
    const { flow, location } = entry;
    if (!Array.isArray(flow.transitions)) continue;
    const flowScopes = scopesForAsset(scopes, location);
    const possibleSourceScopes = flowScopes.length ? scopes : flowScopes;
    if (flowScopes.length === 0) {
      if (beforeRemoval) continue;
      const base = scopes[0];
      flowScopes.push({
        ...base,
        sources: collectFlowActionSources(listAuthoredBundleAssets(bundle), base.constants),
      });
    }
    const priorFlowScopes = previousScopes && scopesForAsset(previousScopes, location);
    const kept = flow.transitions.filter((tr) => {
      if (!isFlowTransition(tr)) return true;
      const hasPossibleSource = flowScopes.some(({ constants }) => {
        const action = resolveStudioString(tr.action, constants)?.trim();
        const from = resolveFlowTransitionSources(tr.from, constants);
        if (action === undefined || !from) return true;
        return possibleSourceScopes.some(({ sources }) => {
          const emitters = sources.byAction.get(action);
          return (
            (beforeRemoval ? Boolean(emitters?.size) : matchesSource(emitters ?? [], from)) ||
            matchesSource(sources.unresolved, from)
          );
        });
      });
      if (hasPossibleSource) return true;

      // Automatic cleanup only removes routes that lost a known widget emitter in this edit.
      if (
        priorFlowScopes &&
        !priorFlowScopes.some(({ constants, sources }) => {
          const action = resolveStudioString(tr.action, constants)?.trim();
          const from = resolveFlowTransitionSources(tr.from, constants);
          if (!action || !from) return false;
          const members = resolveFlowScreenIds(flow.screens, constants);
          const emitters = [...(sources.byAction.get(action) ?? [])].filter((id) =>
            members.includes(id),
          );
          return matchesSource(emitters, from);
        })
      )
        return true;
      removedCount++;
      return false;
    });
    if (kept.length !== flow.transitions.length) {
      next = replaceScreenFlowInBundle(next, entry, { ...flow, transitions: kept });
    }
  }

  return {
    bundle: next,
    removedCount,
  };
}

export interface InteractionCompletenessReport {
  unreachableScreens: Array<{ screenId: string }>;
  orphanedTransitions: Array<{ flowId: string; index: number; action: string; to: string }>;
  unwiredControls: Array<{ screenId: string; nodePath: string; nodeId: string; nodeType: string }>;
  unverifiedBindings: Array<{ storeKey: string; usageCount: number; screens: string[] }>;
}

const INTERACTIVE_WIDGET_TYPES = new Set([
  'button',
  'switch',
  'slider',
  'arc',
  'checkbox',
  'dropdown',
]);

/**
 * Layer-2 completeness analysis (distinct from hard Layer-1 schema validation):
 * flags unreachable screens, orphaned flow transitions, interactive controls without flow/effect/binding,
 * and binding keys that have not yet been simulated in the current session.
 */
export function analyzeInteractionCompleteness(
  bundle: JsonUiPackageBundle,
  verifiedBindingKeys: Set<string> = new Set(),
): InteractionCompletenessReport {
  const allScreens = listScreensInBundle(bundle);
  const flows = listScreenFlowsInBundle(bundle);
  const actionSources = findActionSourcesInBundle(bundle);
  const mainFlow = flows[0]?.flow;

  // 1. Reachability BFS from initial screen
  const unreachableScreens: Array<{ screenId: string }> = [];
  if (allScreens.length > 1) {
    const startId = mainFlow?.initial || allScreens[0].screen.id;
    const visited = new Set<string>([startId]);
    const queue = [startId];
    const transitions = Array.isArray(mainFlow?.transitions) ? mainFlow.transitions : [];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const tr of transitions) {
        const fromMatches = !tr.from || tr.from.length === 0 || tr.from.includes(cur);
        if (fromMatches && tr.to && !visited.has(tr.to)) {
          visited.add(tr.to);
          queue.push(tr.to);
        }
      }
    }
    for (const { screen } of allScreens) {
      if (!visited.has(screen.id)) {
        unreachableScreens.push({ screenId: screen.id });
      }
    }
  }

  // 2. Orphaned transitions (no matching widget emits `tr.action` on `tr.from`)
  const orphanedTransitions: InteractionCompletenessReport['orphanedTransitions'] = [];
  const routedActions = new Set<string>();
  for (const { flow } of flows) {
    if (!Array.isArray(flow.transitions)) continue;
    flow.transitions.forEach((tr, index) => {
      routedActions.add(tr.action);
      const emitters = actionSources.get(tr.action) ?? [];
      const hasValidEmitter =
        emitters.length > 0 &&
        (!tr.from || tr.from.length === 0 || emitters.some((e) => tr.from!.includes(e.screenId)));
      if (!hasValidEmitter) {
        orphanedTransitions.push({
          flowId: flow.id,
          index,
          action: tr.action,
          to: tr.to,
        });
      }
    });
  }

  // 3. Interactive widgets with neither screenFlow route, nor inline effect, nor data binding
  const unwiredControls: InteractionCompletenessReport['unwiredControls'] = [];
  for (const { screen } of allScreens) {
    const walk = (node: JsonUiNode, nodePath: string) => {
      if (INTERACTIVE_WIDGET_TYPES.has(node.type)) {
        const hasBinding = Boolean(node.bindings && Object.keys(node.bindings).length > 0);
        const hasInlineEffect = Boolean(
          Array.isArray(node.events) &&
          node.events.some((ev) => Array.isArray(ev.effects) && ev.effects.length > 0),
        );
        const hasFlowRoute = Boolean(
          Array.isArray(node.events) &&
          node.events.some((ev) => ev.action && routedActions.has(ev.action.trim())),
        );
        if (!hasBinding && !hasInlineEffect && !hasFlowRoute) {
          unwiredControls.push({
            screenId: screen.id,
            nodePath,
            nodeId: node.id || node.type,
            nodeType: node.type,
          });
        }
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) {
          walk(ch, `${nodePath}/${ch.id || 'unnamed'}`);
        }
      }
    };
    const rootChildren = screen.node?.children ?? screen.children ?? [];
    for (const ch of rootChildren) {
      walk(ch, `/${screen.id}/${ch.id || 'unnamed'}`);
    }
  }

  // 4. Binding variables not yet simulated in current session
  const allBindings = listAllBindingsInBundle(bundle);
  const byKey = new Map<string, { usageCount: number; screens: Set<string> }>();
  for (const b of allBindings) {
    const prev = byKey.get(b.storeKey) ?? { usageCount: 0, screens: new Set<string>() };
    prev.usageCount += 1;
    prev.screens.add(b.screenId);
    byKey.set(b.storeKey, prev);
  }
  const unverifiedBindings: InteractionCompletenessReport['unverifiedBindings'] = [];
  for (const [storeKey, info] of byKey.entries()) {
    if (!verifiedBindingKeys.has(storeKey)) {
      unverifiedBindings.push({
        storeKey,
        usageCount: info.usageCount,
        screens: Array.from(info.screens),
      });
    }
  }

  return {
    unreachableScreens,
    orphanedTransitions,
    unwiredControls,
    unverifiedBindings,
  };
}

// --- Diagnostics & Lossless Import/Export ---

function diagnoseStaticActionConflicts(
  bundle: JsonUiPackageBundle,
  manifestValidation: ReturnType<typeof listManifestValidationScopes>,
): ValidationDiagnostic[] {
  const diagnostics: ValidationDiagnostic[] = [];
  const { registrations, canLoadTogether } = getManifestAssetLoadability(bundle);
  const locations = new Map(registrations.map(({ asset, location }) => [asset, location]));
  const ownersByAction = new Map<string, Array<{ asset: unknown; path: string }>>();
  // Sampled scopes establish concrete overlaps only when sampling is proven exhaustive.
  // Otherwise use the conservative pairwise check so uncovered dp/density combinations
  // never slip past static action conflict detection.
  const includedAssets =
    manifestValidation.exact && manifestValidation.sampledOnly && !manifestValidation.truncated
      ? manifestValidation.scopes.map(({ assets }) => new Set(assets))
      : undefined;
  const hasSharedScope = (first: unknown, second: unknown) =>
    includedAssets?.some((assets) => assets.has(first) && assets.has(second)) ??
    canLoadTogether(first, second);

  // The runtime shares an action namespace between the screens and templates it loads.
  for (const type of ['viewScreen', 'viewTemplate'] as const) {
    for (const [asset, location] of locations) {
      if (!isPropertyMap(asset) || asset.type !== type || typeof asset.id !== 'string') continue;
      const id = asset.id;
      const file = 'filePath' in location ? location.filePath : 'root.json';
      const checkEvents = (events: unknown, path: string, nodePath: string) => {
        if (!Array.isArray(events)) return;
        for (const event of events) {
          const action = typeof event?.action === 'string' ? event.action.trim() : '';
          if (!action) continue;
          const owners = ownersByAction.get(action) ?? [];
          if (owners.some((owner) => owner.asset === asset && owner.path === path)) continue;
          const previous = owners.find((owner) => hasSharedScope(owner.asset, asset));
          owners.push({ asset, path });
          ownersByAction.set(action, owners);
          if (!previous) continue;
          diagnostics.push({
            severity: 'error',
            category: 'reference',
            file,
            path: `${path}.events`,
            ...(type === 'viewScreen' && { screenId: id, nodePath }),
            message:
              type === 'viewScreen'
                ? localize(
                    `静态 action "${action}" 必须在文档内全局唯一（已被 "${previous.path}" 使用）`,
                    `Static action "${action}" must be globally unique in the document (already used by "${previous.path}")`,
                  )
                : localize(
                    `组件模板 "${id}" 包含重复静态 action "${action}"（与 "${previous.path}" 冲突，模板内不应硬编码静态 action）`,
                    `Component template "${id}" defines duplicate static action "${action}" (conflicts with "${previous.path}"; avoid hardcoding static actions in templates)`,
                  ),
          });
        }
      };
      const visit = (node: unknown, path: string) => {
        if (!isPropertyMap(node)) return;
        checkEvents(node.events, path, path);
        if (
          (node.type === 'templateRef' || type === 'viewTemplate') &&
          isPropertyMap(node.overrides)
        ) {
          for (const [key, override] of Object.entries(node.overrides)) {
            const owner = !key || key === '.' ? path : `${path}/${key}`;
            if (isPropertyMap(override)) checkEvents(override.events, owner, path);
          }
        }
        for (const child of Array.isArray(node.children) ? node.children : []) {
          visit(child, `${path}/${child?.id || 'unnamed'}`);
        }
        if (isPropertyMap(node.slots)) {
          for (const slotChildren of Object.values(node.slots)) {
            if (!Array.isArray(slotChildren)) continue;
            for (const child of slotChildren) {
              visit(child, `${path}/${child?.id || 'unnamed'}`);
            }
          }
        }
      };
      if (type === 'viewScreen') visit(asset.node ?? asset, `/${id}`);
      else visit(asset.node, `templates/${id}`);
    }
  }
  return diagnostics;
}

function diagnoseScopedConstantReferences(
  scopes: readonly {
    label: string;
    entries: ReturnType<typeof listManifestAssets>;
    constants: Record<string, unknown> | undefined;
    resolution?: CanvasResolution;
  }[],
): ValidationDiagnostic[] {
  const missing = new Map<
    string,
    { diagnostic: Omit<ValidationDiagnostic, 'message'>; labels: Set<string> }
  >();
  const hasConstant = (constants: Record<string, unknown>, keyPath: string) => {
    let value: unknown = constants;
    for (const segment of keyPath.split('.')) {
      if (!isPropertyMap(value) || !Object.hasOwn(value, segment)) return false;
      value = value[segment];
    }
    // An environment-dependent expression can have a defined key with an unknown offline value.
    return true;
  };
  for (const { label, entries, constants, resolution } of scopes) {
    if (!constants) continue;
    const precedingConstants: unknown[] = [];
    const checkedFiles = new Set<string>();
    for (const { asset, location } of entries) {
      if (!isPropertyMap(asset)) continue;
      const file = 'filePath' in location ? location.filePath : 'root.json';
      if ('filePath' in location) {
        if (checkedFiles.has(file)) continue;
        checkedFiles.add(file);
      }
      const rootPath =
        'assetIndex' in location
          ? `${location.variantIndex === undefined ? '' : `variants[${location.variantIndex}].`}assets[${location.assetIndex}]`
          : '$';
      const isConstant = asset.type === 'constant';
      // The parser resolves constant assets in registration order, then loads the remaining assets.
      const available = isConstant
        ? resolveStudioConstants(precedingConstants, resolution)
        : constants;
      if (isConstant) precedingConstants.push(asset);
      const screenId =
        asset.type === 'viewScreen' && typeof asset.id === 'string'
          ? (resolveStudioString(asset.id, available, resolution) ?? asset.id)
          : undefined;
      const visit = (value: unknown, path: string, nodePath?: string, childList = false) => {
        if (typeof value === 'string') {
          const tokens =
            value.startsWith('${expr(') && value.endsWith(')}')
              ? (value.match(/"(?:[^"\\]|\\[\s\S])*"|\$\{constant\.[^{}]+\}/g) ?? [])
              : [value];
          for (const token of tokens) {
            const keyPath = getConstantReferencePath(token);
            if (!keyPath || hasConstant(available, keyPath)) continue;
            const key = JSON.stringify([file, path, token]);
            const existing = missing.get(key);
            if (existing) {
              existing.labels.add(label);
              continue;
            }
            const repairable =
              token === value &&
              nodePath &&
              STYLE_COLOR_BINDING_PROPERTIES.includes(path.split('.').at(-1)!);
            missing.set(key, {
              diagnostic: {
                severity: 'error',
                category: 'reference',
                file,
                path,
                fixToken: token,
                ...(screenId && { screenId, nodePath }),
                ...(repairable && { fixKind: 'replace-missing-constant' }),
              },
              labels: new Set([label]),
            });
          }
        } else if (Array.isArray(value)) {
          for (const [index, item] of value.entries()) {
            let childPath = nodePath;
            if (childList && nodePath) {
              const child = resolveStudioConstant(item, available);
              const id =
                isPropertyMap(child) && typeof child.id === 'string'
                  ? resolveStudioString(child.id, available, resolution)
                  : undefined;
              childPath = `${nodePath}/${id ?? 'unnamed'}`;
            }
            visit(item, `${path}[${index}]`, childPath);
          }
        } else if (isPropertyMap(value)) {
          for (const [field, child] of Object.entries(value)) {
            visit(child, `${path}.${field}`, nodePath, field === 'children');
          }
        }
      };
      visit(asset, rootPath, screenId ? `/${screenId}` : undefined);
    }
  }
  return [...missing.values()].map(({ diagnostic, labels }) => ({
    ...diagnostic,
    message: localize(
      `引用了未定义的常量 "${diagnostic.fixToken}"（资产加载作用域 ${[...labels].slice(0, 3).join('、')}${labels.size > 3 ? ` 等 ${labels.size} 个组合` : ''}）`,
      `References undefined constant "${diagnostic.fixToken}" (asset load scope: ${[...labels].slice(0, 3).join(', ')}${labels.size > 3 ? ` and ${labels.size} total combinations` : ''})`,
    ),
  }));
}

export function diagnoseBundleCompatibility(
  bundle: JsonUiPackageBundle,
  resolution?: CanvasResolution,
  resolvedDocument?: StudioVisualDocument,
): ValidationDiagnostic[] {
  const diagnostics: ValidationDiagnostic[] = [];

  if (!bundle.files['root.json']) {
    diagnostics.push({
      severity: 'error',
      category: 'structure',
      file: 'root.json',
      path: '$',
      message: localize('缺少入口文件 root.json', 'Missing entry manifest root.json'),
    });
    return diagnostics;
  }

  const scopes = getManifestScreenScopes(bundle);
  const reachableVariants = new Set(scopes.flatMap(({ variantIndices }) => variantIndices));
  const rootObj = bundle.files['root.json'] as {
    assets?: unknown;
    variants?: Array<{ assets?: unknown }>;
  };
  const supportedAssetTypes = new Set([
    'constant',
    'imageSet',
    'styleSet',
    'interactionTemplate',
    'viewTemplate',
    'viewScreen',
    'screenFlow',
  ]);
  const filesByPath = new Map<string, unknown>();
  const rawKeyByNormalized = new Map<string, string>();
  for (const [filePath, asset] of Object.entries(bundle.files)) {
    const normalized = normalizeAssetPath(filePath);
    if (!normalized) continue;
    const folded = normalized.toLowerCase();
    const prevKey = rawKeyByNormalized.get(folded);
    if (prevKey !== undefined && prevKey !== filePath) {
      diagnostics.push({
        severity: 'error',
        category: 'structure',
        file: filePath,
        path: filePath,
        message: localize(
          `工程包含归一化后重复的文件路径："${prevKey}" 与 "${filePath}"`,
          `Bundle contains duplicate normalized file paths: "${prevKey}" and "${filePath}"`,
        ),
      });
    } else {
      rawKeyByNormalized.set(folded, filePath);
    }
    filesByPath.set(normalized, asset);
  }
  const reportAssetError = (path: string, message: string) => {
    diagnostics.push({
      severity: 'error',
      category: 'structure',
      file: 'root.json',
      path,
      message,
    });
  };
  const checkRegistrations = (assets: unknown, path: string) => {
    if (assets === undefined) return;
    if (!Array.isArray(assets)) {
      reportAssetError(
        path,
        localize(
          `root.json.${path} 必须是资产注册数组`,
          `root.json.${path} must be an asset registration array`,
        ),
      );
      return;
    }
    for (const [index, entry] of assets.entries()) {
      const field = `${path}[${index}]`;
      const normalized =
        typeof entry === 'string' && !entry.startsWith('/') ? normalizeAssetPath(entry) : undefined;
      let asset: unknown =
        typeof entry === 'string' ? normalized && filesByPath.get(normalized) : entry;
      if (typeof asset === 'string') {
        try {
          asset = JSON.parse(asset);
        } catch {
          // Report invalid JSON as a malformed registration below.
        }
      }
      const type = isPropertyMap(asset)
        ? Object.hasOwn(asset, 'type')
          ? asset.type
          : asset.Type
        : undefined;
      const sourceZh = typeof entry === 'string' ? `文件 "${entry}"` : '内联资产';
      const sourceEn = typeof entry === 'string' ? `file "${entry}"` : 'inline asset';
      if (type === 'fontSet' || normalized === 'fontSet.json') {
        reportAssetError(
          field,
          localize(
            `root.json.${field} 不允许注册 fontSet ${sourceZh}（fontSet.json 仅作为同级伴随文件导出）`,
            `root.json.${field} cannot register fontSet ${sourceEn} (fontSet.json is exported only as a sibling companion file)`,
          ),
        );
      } else if (typeof type !== 'string') {
        reportAssetError(
          field,
          localize(
            `root.json.${field} 的${sourceZh}不存在或缺少有效的资产 type`,
            `root.json.${field} references missing ${sourceEn} or lacks a valid asset type`,
          ),
        );
      } else if (!supportedAssetTypes.has(type)) {
        reportAssetError(
          field,
          localize(
            `root.json.${field} 的${sourceZh}使用了 C++ 运行时不支持的文档资产类型 "${type}"`,
            `root.json.${field} ${sourceEn} uses document asset type "${type}", which is not supported by the C++ runtime`,
          ),
        );
      }
    }
  };
  checkRegistrations(rootObj.assets, 'assets');
  if (Array.isArray(rootObj.variants)) {
    for (const [index, variant] of rootObj.variants.entries()) {
      if (reachableVariants.has(index))
        checkRegistrations(variant?.assets, `variants[${index}].assets`);
    }
  }

  // C++ brookesia_gui_interface parse_style_set_object reads base style fields directly at the
  // top level of each `styleSet.styles["<name>"]` entry (alongside optional `stateStyles` / `partStyles`),
  // and silently ignores a nested `style: { ... }` wrapper.
  for (const [filePath, raw] of Object.entries(bundle.files)) {
    if (!raw || typeof raw !== 'object' || (raw as { type?: string }).type !== 'styleSet') {
      continue;
    }
    const stylesMap = (raw as { styles?: Record<string, unknown> }).styles;
    if (!stylesMap || typeof stylesMap !== 'object') continue;
    for (const [styleName, entry] of Object.entries(stylesMap)) {
      if (
        entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        'style' in entry &&
        (entry as { style?: unknown }).style &&
        typeof (entry as { style?: unknown }).style === 'object'
      ) {
        diagnostics.push({
          severity: 'error',
          category: 'structure',
          file: filePath,
          path: `styles.${styleName}.style`,
          message: localize(
            `命名样式 "${styleName}" 不应嵌套在 "style": { ... } 中（Brookesia C++ styleSet 要求将 bgColor/radius/borderColor 等字段直接平铺在样式条目顶层，与 stateStyles/partStyles 同级，否则 styleRefs 渲染会丢失底色）`,
            `Named style "${styleName}" must not nest fields under "style": { ... } (Brookesia C++ styleSet expects bgColor/radius/borderColor directly at the top level alongside stateStyles/partStyles, otherwise styleRefs will drop background styles)`,
          ),
        });
      }
    }
  }

  const templateMap = new Map(listTemplatesInBundle(bundle).map((t) => [t.id, t]));
  const imageEntries = listImageAssetsInBundle(bundle);
  const imageIds = new Set(imageEntries.map((i) => i.id));
  const styleRefSet = new Set(listStyleRefsInBundle(bundle));
  const registrations = listManifestAssets(bundle);
  const registeredAssets = new Set(registrations.map(({ asset }) => asset));
  const manifestValidation = listManifestValidationScopes(bundle);
  if (manifestValidation.truncated) {
    diagnostics.push({
      severity: 'error',
      category: 'compatibility',
      file: 'root.json',
      path: 'variants',
      message: localize(
        '变体组合预检已达到检查上限，其余组合的页面与模板 ID、模板引用、页面流转、E031、E060 未验证',
        'Variant combination preflight reached its check limit; remaining combinations were not verified for screen/template IDs, templateRefs, screenFlow, E031, or E060',
      ),
    });
  }
  const activeRegistrations = resolution ? listManifestAssets(bundle, resolution) : [];
  const activeScope = resolution && {
    label: localize('当前画布', 'Current canvas'),
    entries: activeRegistrations.filter(({ confirmed }) => confirmed),
    constants: resolvedDocument?.constants ?? getStudioConstants(bundle, resolution),
  };
  const ownershipScopes = [...manifestValidation.scopes, ...(activeScope ? [activeScope] : [])];
  diagnostics.push(
    ...diagnoseScopedConstantReferences(
      ownershipScopes.map((scope) =>
        scope === activeScope && resolution
          ? {
              ...scope,
              resolution,
              label: localize(
                `当前画布 ${resolution.width}×${resolution.height} / density ${resolution.density}`,
                `Current canvas ${resolution.width}×${resolution.height} / density ${resolution.density}`,
              ),
            }
          : scope,
      ),
    ),
  );
  const resolveScopedId = (value: string, scope: (typeof ownershipScopes)[number]) =>
    resolveStudioString(value, scope.constants, scope === activeScope ? resolution : undefined) ??
    (value.startsWith('${') ? value : undefined);

  const describeIdLocation = (location: AssetLocation) => {
    if ('filePath' in location) return { file: location.filePath, path: 'id' };
    const prefix = location.variantIndex === undefined ? '' : `variants[${location.variantIndex}].`;
    return { file: 'root.json', path: `${prefix}assets[${location.assetIndex}].id` };
  };
  const reportedDuplicateIds = new Set<string>();
  for (const scope of ownershipScopes) {
    const ids = new Map<string, { type: string; location: AssetLocation }>();
    for (const { asset, location } of scope.entries) {
      if (
        !isPropertyMap(asset) ||
        (asset.type !== 'viewScreen' && asset.type !== 'viewTemplate') ||
        typeof asset.id !== 'string'
      )
        continue;
      const id = resolveScopedId(asset.id, scope);
      if (!id) continue;
      const previous = ids.get(id);
      if (!previous) {
        ids.set(id, { type: asset.type, location });
        continue;
      }
      if (sameAssetDefinition(previous.location, location)) continue;
      const source = describeIdLocation(location);
      const other = describeIdLocation(previous.location);
      const key = JSON.stringify([id, source, other]);
      if (reportedDuplicateIds.has(key)) continue;
      reportedDuplicateIds.add(key);
      diagnostics.push({
        severity: 'error',
        category: 'structure',
        ...source,
        message: localize(
          `重复的顶层节点 ID "${id}"（${scope.label}）: ${asset.type} 与 ${other.file} 中的 ${previous.type}（${other.path}）同名`,
          `Duplicate top-level node ID "${id}" (${scope.label}): ${asset.type} conflicts with ${previous.type} in ${other.file} (${other.path})`,
        ),
      });
    }
  }

  // Downsample/format rules checked against the native C code generator:
  // - Images: non-interlaced 8-bit PNG only (JPEG fails static image asset codegen).
  // - frameView.autoRegisterOutput=false corresponds to generator error E011.
  // - rangeProps.step < 1 corresponds to generator error E055.
  for (const img of imageEntries) {
    const srcLower = String(img.src || '').toLowerCase();
    if (!srcLower.endsWith('.png')) {
      diagnostics.push({
        severity: 'error',
        category: 'compatibility',
        file: 'images/index.json',
        path: `images.${img.id}`,
        message: localize(
          `仅支持非交错 8-bit PNG 图片，不支持 "${img.src}"`,
          `Only non-interlaced 8-bit PNG images are supported; "${img.src}" is unsupported`,
        ),
      });
      continue;
    }
    const cleanBinKey = `images/${String(img.src).replace(/^\.\//, '')}`;
    const rawBin = bundle.binaryAssets?.[cleanBinKey] ?? bundle.binaryAssets?.[img.src];
    if (rawBin) {
      const bytes = typeof rawBin === 'string' ? base64ToUint8Array(rawBin) : rawBin;
      const hdr = inspectPngHeader(bytes);
      if (!hdr.isPng || hdr.bitDepth !== 8 || hdr.interlaceMethod !== 0) {
        diagnostics.push({
          severity: 'error',
          category: 'compatibility',
          file: 'images/index.json',
          path: `images.${img.id}`,
          message: localize(
            `PNG "${img.src}" 必须为非交错 8-bit 格式 (实际 bitDepth=${hdr.bitDepth}, interlace=${hdr.interlaceMethod})`,
            `PNG "${img.src}" must be non-interlaced 8-bit (got bitDepth=${hdr.bitDepth}, interlace=${hdr.interlaceMethod})`,
          ),
        });
      }
    }
  }

  const authoredScreens = [
    ...listScreensInBundle(bundle),
    ...registrations.flatMap(({ asset, location }) => {
      const screen = asset as Partial<JsonUiScreenAsset>;
      return 'assetIndex' in location &&
        screen.type === 'viewScreen' &&
        typeof screen.id === 'string'
        ? [{ filePath: 'root.json', screen: screen as JsonUiScreenAsset }]
        : [];
    }),
  ];
  const templateFilePaths = new Map(
    Object.entries(bundle.files).map(([path, asset]) => [asset, path]),
  );
  const templateOwners = [
    ...authoredScreens.map(({ filePath, screen }) => ({
      filePath,
      asset: screen,
      node: screen.node ?? screen,
    })),
    ...listAuthoredTemplatesInBundle(bundle).map((asset) => ({
      filePath: templateFilePaths.get(asset) ?? 'root.json',
      asset,
      node: asset.node,
    })),
  ];
  for (const { filePath, asset, node: root } of templateOwners) {
    const registered = registeredAssets.has(asset);
    const ownerScopes = registered
      ? manifestValidation.scopes.filter(({ assets }) => assets.includes(asset))
      : [scopes[0]];
    const reported = new Set<string>();
    for (const scope of ownerScopes) {
      const { constants } = scope;
      const checkInteractionRefs = (node: Record<string, unknown>, path: string) => {
        const raw = node.interactionRefs !== undefined ? node.interactionRefs : node.interaction_refs;
        if (raw === undefined) return;
        const refs = resolveStudioConstant(raw, constants);
        if (!Array.isArray(refs)) return;
        for (const ref of refs) {
          const id = typeof ref === 'string' && resolveStudioString(ref, constants);
          if (!id || scope.assets.some((entry) =>
            isPropertyMap(entry) && entry.type === 'interactionTemplate' &&
            typeof entry.id === 'string' && resolveStudioString(entry.id, constants) === id
          )) continue;
          const key = JSON.stringify([path, 'interactionRefs', id]);
          if (reported.has(key)) continue;
          reported.add(key);
          diagnostics.push({
            severity: 'warning', category: 'reference', file: filePath, path: `${path}.interactionRefs`,
            message: localize(
              `interactionRefs 引用了 ${scope.label} 中不存在的交互模板「${id}」`,
              `interactionRefs references missing interactionTemplate "${id}" in ${scope.label}`,
            ),
          });
        }
      };
      const checkTemplateReferences = (value: unknown, path: string) => {
        const node = resolveStudioConstant(value, constants);
        if (!isPropertyMap(node)) return;
        checkInteractionRefs(node, path);
        const slots = resolveStudioConstant(node.slots, constants);
        if (resolveStudioConstant(node.type, constants) === 'templateRef') {
          const reference = node.templateId ?? node.template_id;
          const definitions = typeof reference === 'string'
            ? listScopedTemplateDefinitions(scope, reference)
            : [];
          const available = definitions.length > 0 ||
            (!registered && typeof reference === 'string' && templateMap.has(reference));
          const key = JSON.stringify([path, reference]);
          if (!available && !reported.has(key)) {
            reported.add(key);
            diagnostics.push({
              severity: 'error',
              category: 'reference',
              file: filePath,
              path,
              ...(asset.type === 'viewScreen' ? { screenId: asset.id, nodePath: path } : {}),
              message: localize(
                `templateRef 引用了 ${scope.label} 中不存在或无法解析的模板 "${String(reference ?? '')}"`,
                `templateRef references a missing or unresolvable template "${String(reference ?? '')}" in ${scope.label}`,
              ),
            });
          }
          const legacy = isPropertyMap(node.templateRef) ? node.templateRef : undefined;
          const layers = [
            ['templateRef.overrides', resolveStudioConstant(legacy?.overrides, constants)],
            ['overrides', resolveStudioConstant(node.overrides, constants)],
          ] as const;
          for (const { asset: master } of definitions) {
            if (!isPropertyMap(master.node)) continue;
            const instance = { ...node, slots } as JsonUiNode;
            let tree: TemplateBranch | undefined;
            for (const [layer, overrides] of layers) {
              if (!isPropertyMap(overrides)) continue;
              tree ??= templateRootBranch(expandTemplateSlots(master, instance), { constants });
              for (const [key, raw] of Object.entries(overrides)) {
                const patch = resolveStudioConstant(raw, constants);
                if (!isPropertyMap(patch)) continue;
                const overridePath = `${path}.${layer}.${key}`;
                checkInteractionRefs(patch, overridePath);
                const target = findTemplateTarget(tree, templatePathParts(key), { constants });
                if (!target) continue;
                const type = resolveStudioConstant(target.branch.node.type, constants);
                if (typeof type !== 'string' || type === 'templateRef' || type.includes('${')) continue;
                const field = getIncompatibleOverrideField(canonicalizeNodePatchAliases(patch), type);
                if (!field) continue;
                const fieldPath = `${overridePath}.${field}`;
                if (reported.has(fieldPath)) continue;
                reported.add(fieldPath);
                diagnostics.push({
                  severity: layer === 'overrides' ? 'error' : 'warning',
                  category: 'compatibility', file: filePath, path: fieldPath,
                  ...(asset.type === 'viewScreen' ? { screenId: asset.id, nodePath: path } : {}),
                  message: localize(
                    `模板覆盖目标「${key}」(${type}) 不支持 ${field}（${scope.label}）`,
                    `Template override target "${key}" (${type}) does not support ${field} in ${scope.label}`,
                  ),
                });
              }
            }
          }
        }
        for (const rawChildren of [
          node.children,
          ...Object.values(isPropertyMap(slots) ? slots : {}),
        ]) {
          const children = resolveStudioConstant(rawChildren, constants);
          if (!Array.isArray(children)) continue;
          for (const child of children) {
            const expanded = resolveStudioConstant(child, constants);
            if (!isPropertyMap(expanded)) continue;
            const id = resolveStudioConstant(expanded.id, constants);
            checkTemplateReferences(expanded, `${path}/${typeof id === 'string' ? id : 'unnamed'}`);
          }
        }
      };
      checkTemplateReferences(root, `/${asset.id}`);
    }
  }

  const checkNodeStructure = (
    filePath: string,
    screen: JsonUiScreenAsset | JsonUiTemplateAsset,
    rawRootNode: unknown,
    scope: (typeof ownershipScopes)[number],
  ) => {
    const scopeResolution = scope === activeScope ? resolution : undefined;
    const resolve = (value: unknown) => resolveStudioValue(value, scope.constants, scopeResolution);
    const rootPath = `/${screen.id}`;
    const reportUnresolvedNode = (
      path: string,
      expectedZh: string,
      expectedEn: string,
      authored: unknown,
    ) => {
      diagnostics.push({
        severity: 'error',
        category: 'structure',
        file: filePath,
        path,
        ...(screen.type === 'viewScreen' ? { screenId: screen.id, nodePath: path } : {}),
        message: localize(
          `无法解析为${expectedZh}${typeof authored === 'string' ? ` "${authored}"` : ''}（${scope.label}）`,
          `Could not resolve to ${expectedEn}${typeof authored === 'string' ? ` "${authored}"` : ''} (${scope.label})`,
        ),
      });
    };
    const resolveNode = (
      value: unknown,
      parentPath: string,
      fieldPath: string,
      isRoot = false,
    ): JsonUiNode | undefined => {
      const properties = resolve(value);
      if (!isPropertyMap(properties)) {
        reportUnresolvedNode(fieldPath, '控件对象', 'a widget object', value);
        return undefined;
      }
      const id = resolve(properties.id);
      const path = isRoot ? rootPath : `${parentPath}/${typeof id === 'string' ? id : 'unnamed'}`;
      const children: JsonUiNode[] = [];
      const slots = resolve(properties.slots);
      const lists = [
        ['children', properties.children] as const,
        ...Object.entries(isPropertyMap(slots) ? slots : {}).map(
          ([key, raw]) => [`slots.${key}`, raw] as const,
        ),
      ];
      for (const [name, raw] of lists) {
        if (raw === undefined) continue;
        const list = resolve(raw);
        if (!Array.isArray(list)) {
          reportUnresolvedNode(`${path}.${name}`, '控件列表', 'a widget list', raw);
          continue;
        }
        for (const [index, child] of list.entries()) {
          const resolved = resolveNode(child, path, `${path}.${name}[${index}]`);
          if (resolved) children.push(resolved);
        }
      }
      return { ...properties, id, type: resolve(properties.type), children } as JsonUiNode;
    };
    const screenRootNode = resolveNode(rawRootNode, rootPath, rootPath, true);
    if (!screenRootNode) return;
    if (screen.type === 'viewTemplate' && screenRootNode.id !== undefined) {
      diagnostics.push({
        severity: 'error',
        category: 'structure',
        file: filePath,
        path: screen.id,
        message: localize(
          'viewTemplate.node 根节点禁止包含 id 字段（parser 会自动注入模板/实例 id）',
          'viewTemplate.node root must not include an id field (the parser injects the template/instance id automatically)',
        ),
      });
    }
    // Collect node paths on this screen so relativeTo & targetTextInput references can be verified
    const screenNodePathSet = new Set<string>();
    const screenTextInputPathSet = new Set<string>();
    const indexScreenNode = (node: JsonUiNode, nodePath: string) => {
      screenNodePathSet.add(nodePath);
      if (node.type === 'textInput') {
        screenTextInputPathSet.add(nodePath);
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) {
          indexScreenNode(ch, `${nodePath}/${ch.id || 'unnamed'}`);
        }
      }
    };
    indexScreenNode(screenRootNode, rootPath);

    const checkNode = (
      node: JsonUiNode,
      nodePath: string,
      isScreenRoot = false,
      inheritedFont?: string,
    ) => {
      if (!isScreenRoot && !KNOWN_NODE_TYPES.has(node.type)) {
        diagnostics.push({
          severity: 'error',
          category: 'structure',
          file: filePath,
          path: nodePath,
          screenId: screen.id,
          nodePath,
          message: localize(
            `未知控件类型 "${String(node.type)}"（不符合 JSON UI 0.1.1 契约）`,
            `Unknown widget type "${String(node.type)}" (not valid in JSON UI 0.1.1)`,
          ),
        });
      }
      const resolvedLayout = resolve(node.layout);
      if (
        isPropertyMap(resolvedLayout) &&
        resolvedLayout.type === 'flex' &&
        Array.isArray(node.children) &&
        node.children.length >= 2
      ) {
        for (const child of node.children) {
          const childPlacement = resolve(child.placement);
          if (!isPropertyMap(childPlacement)) continue;
          const mode = resolve(childPlacement.mode);
          const width = resolve(childPlacement.width);
          const height = resolve(childPlacement.height);
          const isFullSpan =
            width === 'match' || height === 'match' || width === '100%' || height === '100%';
          if (mode === 'absolute' && isFullSpan) {
            const childPath = `${nodePath}/${child.id || 'unnamed'}`;
            diagnostics.push({
              severity: 'warning',
              category: 'compatibility',
              file: filePath,
              path: `${childPath}.placement`,
              screenId: screen.id,
              nodePath: childPath,
              message: localize(
                `Flex 容器 "${nodePath}" 包含绝对定位且铺满尺寸的子节点 "${childPath}"（mode="absolute" + match/100%）。LVGL Flex 仍可能将其计入流式占位并把后续兄弟节点顶出画布；请改用父容器自身 style 背景，或在外层使用自由布局（layout.type="none"）拆分背景层与 Flex 内容层。`,
                `Flex container "${nodePath}" contains a full-span absolute child "${childPath}" (mode="absolute" + match/100%). LVGL Flex may still reserve flow space for it and push later siblings off-canvas; use the parent's own style background or separate background and Flex layers under a free-layout (layout.type="none") wrapper.`,
              ),
            });
          }
        }
      }
      if (!isScreenRoot && node.type !== 'templateRef' &&
          (node.mount_mode !== undefined || node.mountMode !== undefined)) {
        diagnostics.push({
          severity: 'error', category: 'compatibility', file: filePath,
          path: `${nodePath}.mountMode`, screenId: screen.id, nodePath,
          message: localize('只有屏幕根节点可以设置 mountMode', 'Only screen roots support mountMode'),
        });
      }
      const styleRefs = resolve(node.style_refs ?? node.styleRefs);
      if (Array.isArray(styleRefs)) {
        for (const sr of styleRefs) {
          if (sr && !styleRefSet.has(sr)) {
            diagnostics.push({
              severity: 'warning',
              category: 'reference',
              file: filePath,
              path: `${nodePath}.styleRefs`,
              screenId: screen.id,
              nodePath,
              message: localize(
                `styleRefs 引用了未定义的命名样式 "${sr}"`,
                `styleRefs references undefined named style "${sr}"`,
              ),
            });
          }
        }
      }
      if (node.placement?.relativeTo) {
        const rawRel = String(node.placement.relativeTo).trim();
        const vm = /^\$\{view\.([^}]+)\}$/.exec(rawRel);
        if (vm) {
          const targetAbs = `/${screen.id}/${vm[1].split('.').join('/')}`;
          if (!screenNodePathSet.has(targetAbs)) {
            diagnostics.push({
              severity: 'warning',
              category: 'reference',
              file: filePath,
              path: `${nodePath}.placement.relativeTo`,
              screenId: screen.id,
              nodePath,
              message: localize(
                `相对定位目标 "${rawRel}" 在当前页面不存在`,
                `Relative positioning target "${rawRel}" does not exist on this screen`,
              ),
            });
          }
        }
      }
      if (node.type === 'keyboard' && node.keyboardProps?.targetTextInput) {
        const rawTarget = String(node.keyboardProps.targetTextInput).trim();
        let resolvedAbs = rawTarget;
        const vm = /^\$\{view\.([^}]+)\}$/.exec(rawTarget);
        if (vm) {
          resolvedAbs = `/${screen.id}/${vm[1].split('.').join('/')}`;
        } else if (!rawTarget.startsWith('/')) {
          resolvedAbs = `/${screen.id}/${rawTarget.split('.').join('/')}`;
        }
        if (!screenTextInputPathSet.has(resolvedAbs)) {
          diagnostics.push({
            severity: 'warning',
            category: 'reference',
            file: filePath,
            path: `${nodePath}.keyboardProps.targetTextInput`,
            screenId: screen.id,
            nodePath,
            message: localize(
              `键盘绑定的输入框 "${rawTarget}" 在当前页面未找到`,
              `Keyboard target textInput "${rawTarget}" was not found on this screen`,
            ),
          });
        }
      }
      if (node.type === 'button' && node.labelProps) {
        diagnostics.push({
          severity: 'error',
          category: 'structure',
          file: filePath,
          path: nodePath,
          screenId: screen.id,
          nodePath,
          message: localize(
            'button 节点不允许直接挂载 labelProps，文本应作为子 label 节点表达',
            'button nodes cannot carry labelProps directly; represent text using a child label node',
          ),
        });
      }
      if (node.type === 'frameView' && node.frameViewProps?.autoRegisterOutput === false) {
        diagnostics.push({
          severity: 'error',
          category: 'compatibility',
          file: filePath,
          path: `${nodePath}.frameViewProps.autoRegisterOutput`,
          screenId: screen.id,
          nodePath,
          message: localize(
            'frameViewProps.autoRegisterOutput=false 不被固件导出支持，请保持默认开启',
            'frameViewProps.autoRegisterOutput=false is not supported by firmware export; keep it enabled',
          ),
        });
      }
      if (node.rangeProps?.step !== undefined && node.rangeProps.step < 1) {
        diagnostics.push({
          severity: 'error',
          category: 'compatibility',
          file: filePath,
          path: `${nodePath}.rangeProps.step`,
          screenId: screen.id,
          nodePath,
          message: localize(
            `rangeProps.step 必须大于或等于 1，当前值: ${node.rangeProps.step}`,
            `rangeProps.step must be >= 1 (current: ${node.rangeProps.step})`,
          ),
        });
      }
      if (Array.isArray(node.animations)) {
        const animIds = new Set<string>();
        for (const anim of node.animations as JsonUiAnimation[]) {
          if (anim.id) {
            if (animIds.has(anim.id)) {
              diagnostics.push({
                severity: 'error',
                category: 'structure',
                file: filePath,
                path: `${nodePath}.animations`,
                screenId: screen.id,
                nodePath,
                message: localize(
                  `节点存在重复动画 id: "${anim.id}"`,
                  `Duplicate animation id on node: "${anim.id}"`,
                ),
              });
            }
            animIds.add(anim.id);
          }
          if ((anim.fromMode as string) === 'relative') {
            diagnostics.push({
              severity: 'error',
              category: 'structure',
              file: filePath,
              path: `${nodePath}.animations`,
              screenId: screen.id,
              nodePath,
              message: localize(
                '动画 fromMode 仅支持 "absolute" 或 "current"，不允许 "relative"',
                'Animation fromMode only supports "absolute" or "current", not "relative"',
              ),
            });
          }
          if ((anim.toMode as string) === 'current') {
            diagnostics.push({
              severity: 'error',
              category: 'structure',
              file: filePath,
              path: `${nodePath}.animations`,
              screenId: screen.id,
              nodePath,
              message: localize(
                '动画 toMode 仅支持 "absolute" 或 "relative"，不允许 "current"',
                'Animation toMode only supports "absolute" or "relative", not "current"',
              ),
            });
          }
          if ((anim.duration ?? 0) < 0 || (anim.delay ?? 0) < 0 || (anim.repeat ?? 0) < 0) {
            diagnostics.push({
              severity: 'error',
              category: 'structure',
              file: filePath,
              path: `${nodePath}.animations`,
              screenId: screen.id,
              nodePath,
              message: localize(
                '动画 duration / delay / repeat 必须为非负整数',
                'Animation duration, delay, and repeat must be non-negative integers',
              ),
            });
          }
        }
      }
      if (node.type === 'image' && node.imageProps?.src) {
        const match = String(node.imageProps.src).match(/^\$\{image\.([^}]+)\}$/);
        if (!match) {
          diagnostics.push({
            severity: 'error',
            category: 'structure',
            file: filePath,
            path: `${nodePath}.imageProps.src`,
            screenId: screen.id,
            nodePath,
            message: localize(
              `imageProps.src 必须使用 "\${image.<id>}" 语法，当前值: "${node.imageProps.src}"`,
              `imageProps.src must use "\${image.<id>}" syntax (current: "${node.imageProps.src}")`,
            ),
          });
        } else if (!imageIds.has(match[1])) {
          diagnostics.push({
            severity: 'warning',
            category: 'reference',
            file: filePath,
            path: `${nodePath}.imageProps.src`,
            screenId: screen.id,
            nodePath,
            message: localize(
              `引用了未在 imageSet 中登记的图片资源 "${match[1]}"`,
              `References image asset "${match[1]}", which is not registered in imageSet`,
            ),
          });
        }
      }
      if (node.style?.font && !String(node.style.font).startsWith('${font.')) {
        diagnostics.push({
          severity: 'warning',
          category: 'reference',
          file: filePath,
          path: `${nodePath}.style.font`,
          screenId: screen.id,
          nodePath,
          message: localize(
            `style.font 应使用严格命名空间引用 "\${font.<id>}"，当前值: "${String(node.style.font)}"`,
            `style.font should use the strict "\${font.<id>}" namespace reference (current: "${String(node.style.font)}")`,
          ),
        });
      }
      const effectiveFont = node.style?.font ?? inheritedFont;
      const authoredText = [
        node.labelProps?.text,
        node.textInputProps?.text,
        node.textInputProps?.placeholder,
        ...(Array.isArray(node.dropdownProps?.options) ? node.dropdownProps.options : []),
      ]
        .filter((t): t is string => typeof t === 'string' && t.length > 0)
        .join(' ');
      if (authoredText && hasFontGlyphMismatch(authoredText, effectiveFont)) {
        diagnostics.push({
          severity: 'warning',
          category: 'compatibility',
          file: filePath,
          path: `${nodePath}.style.font`,
          screenId: screen.id,
          nodePath,
          fixKind: 'switch-to-zh-font',
          message: localize(
            `包含中文字符，但当前字体（${effectiveFont || '默认英文字体'}）不含中文字形，建议切换为 \${font.zh_CN}`,
            `Contains CJK characters, but the current font (${effectiveFont || 'default Latin font'}) lacks CJK glyphs; switch to \${font.zh_CN}`,
          ),
        });
      }
      if (node.bindings && typeof node.bindings === 'object') {
        for (const [fieldPath, rawStoreKey] of Object.entries(node.bindings)) {
          if (!rawStoreKey || isBindingFieldCompatible(node.type, fieldPath)) continue;
          const recommended = getRecommendedBindingField(node.type);
          diagnostics.push({
            severity: 'warning',
            category: 'compatibility',
            file: filePath,
            path: `${nodePath}.bindings.${fieldPath}`,
            screenId: screen.id,
            nodePath,
            fixKind: 'fix-binding-field',
            fixToken: fieldPath,
            message: localize(
              `${node.type} 控件不支持绑定字段 ${fieldPath}（推送 ${rawStoreKey} 不会刷新），建议改绑为 ${recommended}`,
              `Widget ${node.type} does not support binding field ${fieldPath} (pushing ${rawStoreKey} will not refresh it); rebind to ${recommended}`,
            ),
          });
        }
      }
      const colorFields = [
        'bgColor',
        'bgGradientColor',
        'textColor',
        'borderColor',
        'shadowColor',
        'arcColor',
        'arcGradientColor',
        'lineColor',
      ] as const;
      for (const cf of colorFields) {
        const val = node.style?.[cf];
        if (typeof val === 'string' && val.trim()) {
          const v = val.trim();
          const validColor = /^#[0-9a-fA-F]{6}$/.test(v) || /^\$\{[^}]+\}$/.test(v);
          if (!validColor) {
            diagnostics.push({
              severity: 'error',
              category: 'structure',
              file: filePath,
              path: `${nodePath}.style.${cf}`,
              screenId: screen.id,
              nodePath,
              message: localize(
                `颜色字段 style.${cf} 必须为 #RRGGBB 或 \${constant.*} / \${color.*} 引用（透明容器可留空，不支持 "${v}"）`,
                `Color field style.${cf} must be #RRGGBB or a \${constant.*} / \${color.*} reference (leave empty for transparent containers; "${v}" is unsupported)`,
              ),
            });
          }
        }
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) {
          checkNode(child, `${nodePath}/${child.id || 'unnamed'}`, false, effectiveFont);
        }
      }
    };

    checkNode(screenRootNode, rootPath, screen.type === 'viewScreen');
  };

  const reportedNodeDiagnostics = new Set<string>();
  for (const { filePath, asset, node } of templateOwners) {
    const ownerScopes = registeredAssets.has(asset)
      ? ownershipScopes.filter(({ entries }) => entries.some((entry) => entry.asset === asset))
      : [scopes[0]];
    for (const scope of ownerScopes) {
      const before = diagnostics.length;
      const id = resolveScopedId(asset.id, scope) ?? asset.id;
      checkNodeStructure(filePath, id === asset.id ? asset : { ...asset, id }, node, scope);
      for (const diagnostic of diagnostics.splice(before)) {
        const key = JSON.stringify(diagnostic);
        if (reportedNodeDiagnostics.has(key)) continue;
        reportedNodeDiagnostics.add(key);
        diagnostics.push(diagnostic);
      }
    }
  }

  diagnostics.push(...diagnoseStaticActionConflicts(bundle, manifestValidation));

  const ownershipByScope = new Map(
    ownershipScopes.map((scope) => [
      scope,
      {
        flowIds: new Set<string>(),
        claimedScreens: new Map<string, string>(),
        actionTargets: new Map<string, string>(),
      },
    ]),
  );
  for (const { filePath, flow: authoredFlow, location } of listAuthoredScreenFlowsInBundle(
    bundle,
  )) {
    const flowScopes = scopesForAsset(ownershipScopes, location);
    const reportedOwnershipConflicts = new Set<string>();
    const reportedActionConflicts = new Set<string>();
    const reportedReferences = new Set<string>();
    const reportOwnershipConflict = (path: string, message: string) => {
      if (reportedOwnershipConflicts.has(message)) return;
      reportedOwnershipConflicts.add(message);
      diagnostics.push({ severity: 'error', category: 'structure', file: filePath, path, message });
    };
    const checkReferences = (
      scope: (typeof ownershipScopes)[number],
      screenAssets: readonly unknown[],
    ) => {
      const scopeResolution = scope === activeScope ? resolution : undefined;
      const resolveId = (reference: unknown) => {
        const value = resolveStudioConstant(reference, scope.constants);
        if (typeof value !== 'string') return undefined;
        // Preserve equality between identical environment-dependent IDs in offline scopes.
        return (
          resolveStudioString(value, scope.constants, scopeResolution) ??
          (!scopeResolution && value.startsWith('${expr(') && value.includes('${env.')
            ? value
            : undefined)
        );
      };
      const loaded = new Set(
        screenAssets.flatMap((asset) => {
          const screen = asset as Partial<JsonUiScreenAsset>;
          const id = screen.type === 'viewScreen' ? resolveId(screen.id) : undefined;
          return id ? [id] : [];
        }),
      );
      if (scope === activeScope) {
        for (const id of resolvedDocument?.screenIds ?? []) loaded.add(id);
      }
      const flowId = resolveId(authoredFlow.id) ?? authoredFlow.id;
      const report = (
        field: string,
        reason: string,
        category: 'reference' | 'structure' = 'reference',
      ) => {
        const path = `screenFlow.${flowId}.${field}`;
        const key = JSON.stringify([path, reason]);
        if (reportedReferences.has(key)) return;
        reportedReferences.add(key);
        diagnostics.push({
          severity: 'error',
          category,
          file: filePath,
          path,
          message: localize(`${reason}（${scope.label}）`, `${reason} (${scope.label})`),
        });
      };
      const checkLoaded = (field: string, reference: unknown, wildcard = false) => {
        const id = resolveId(reference);
        if (id === '*' && wildcard) return id;
        if (!id)
          report(
            field,
            localize(
              `screenFlow 屏幕引用无法解析 "${String(reference ?? '')}"`,
              `screenFlow screen reference could not be resolved "${String(reference ?? '')}"`,
            ),
          );
        else if (!loaded.has(id))
          report(
            field,
            localize(
              `screenFlow 引用了不存在的屏幕 "${id}"`,
              `screenFlow references non-existent screen "${id}"`,
            ),
          );
        return id;
      };
      const rawScreens = resolveStudioConstant(authoredFlow.screens, scope.constants);
      const members = new Set<string>();
      if (Array.isArray(rawScreens)) {
        for (const reference of rawScreens) {
          const id = checkLoaded('screens', reference);
          if (id) members.add(id);
        }
      } else {
        report(
          'screens',
          localize(
            'screenFlow.screens 无法解析为屏幕列表',
            'screenFlow.screens could not be resolved to a screen list',
          ),
        );
      }
      const initial = checkLoaded('initial', authoredFlow.initial);
      if (initial && !members.has(initial)) {
        report(
          'initial',
          localize(
            `初始屏幕 "${initial}" 未包含在 flow.screens 中`,
            `Initial screen "${initial}" is not included in flow.screens`,
          ),
        );
      }

      const routes = resolveFlowTransitions(authoredFlow.transitions, scope.constants);
      if (!routes && authoredFlow.transitions !== undefined) {
        report(
          'transitions',
          localize(
            'screenFlow.transitions 无法解析为跳转列表',
            'screenFlow.transitions could not be resolved to a transition list',
          ),
        );
      }
      const routeKeys = new Set<string>();
      for (const [index, tr] of (routes ?? []).entries()) {
        if (!isPropertyMap(tr)) continue;
        const to = checkLoaded(`transitions[${index}].to`, tr.to);
        if (to && !members.has(to)) {
          report(
            `transitions[${index}].to`,
            localize(
              `跳转目标 "${to}" 不在当前 flow.screens 列表中`,
              `Transition target "${to}" is not in flow.screens`,
            ),
          );
        }
        const rawSources =
          tr.from === undefined ? [] : resolveStudioConstant(tr.from, scope.constants);
        if (!Array.isArray(rawSources)) {
          report(
            `transitions[${index}].from`,
            localize(
              '跳转来源无法解析为屏幕列表',
              'Transition source could not be resolved to a screen list',
            ),
          );
          continue;
        }
        const action = resolveId(tr.action);
        for (const reference of rawSources.length ? rawSources : ['*']) {
          const from = checkLoaded(`transitions[${index}].from`, reference, true);
          if (!from) continue;
          if (from !== '*' && !members.has(from)) {
            report(
              `transitions[${index}].from`,
              localize(
                `跳转来源 "${from}" 不在当前 flow.screens 列表中`,
                `Transition source "${from}" is not in flow.screens`,
              ),
            );
          }
          if (!action) continue;
          const routeKey = JSON.stringify([from, action]);
          if (routeKeys.has(routeKey)) {
            report(
              'transitions',
              localize(
                `同一来源 "${from}" 与 action "${action}" 的路由重复定义`,
                `Duplicate transition route for source "${from}" and action "${action}"`,
              ),
              'structure',
            );
          }
          routeKeys.add(routeKey);
        }
      }
    };
    for (const scope of flowScopes) {
      checkReferences(
        scope,
        scope.entries.map(({ asset }) => asset),
      );
      const { flowIds, claimedScreens, actionTargets } = ownershipByScope.get(scope)!;
      const scopeResolution = scope === activeScope ? resolution : undefined;
      const flowId =
        resolveStudioString(authoredFlow.id, scope.constants, scopeResolution) ?? authoredFlow.id;
      if (flowIds.has(flowId)) {
        reportOwnershipConflict(
          `screenFlow.${flowId}.id`,
          localize(`重复的 screenFlow id "${flowId}"`, `Duplicate screenFlow id "${flowId}"`),
        );
      }
      flowIds.add(flowId);
      const screenIds = resolveFlowScreenIds(
        authoredFlow.screens,
        scope.constants,
        scopeResolution,
      );
      for (const sid of new Set(screenIds)) {
        const prevOwner = claimedScreens.get(sid);
        if (prevOwner === undefined) {
          claimedScreens.set(sid, flowId);
        } else {
          reportOwnershipConflict(
            `screenFlow.${flowId}.screens`,
            localize(
              `屏幕 "${sid}" 同时被多个 screenFlow ("${prevOwner}" 和 "${flowId}") 声明`,
              `Screen "${sid}" is claimed by multiple screenFlows ("${prevOwner}" and "${flowId}")`,
            ),
          );
        }
      }
      // Mirror tools/jsonui_codegen/jsonui_codegen/emit_flow.py::action_bindings:
      // expand wildcard `from` across the flow's screens, let explicit `from` win within the same flow,
      // and check E060 conflicts per (sourceScreen, action).
      const resolvedTransitions =
        resolveFlowTransitions(authoredFlow.transitions, scope.constants) ?? [];
      const effectiveFlowScreens: string[] = [];
      if (screenIds.length > 0) {
        for (const sid of screenIds) {
          if (sid && !effectiveFlowScreens.includes(sid)) effectiveFlowScreens.push(sid);
        }
      } else {
        const addFlowScreen = (sid: string | undefined) => {
          if (sid && sid !== '*' && !effectiveFlowScreens.includes(sid)) {
            effectiveFlowScreens.push(sid);
          }
        };
        addFlowScreen(resolveStudioString(authoredFlow.initial, scope.constants, scopeResolution));
        for (const tr of resolvedTransitions) {
          if (!isFlowTransition(tr)) continue;
          const sources = resolveFlowTransitionSources(tr.from, scope.constants);
          if (sources) {
            for (const s of sources) addFlowScreen(s);
          }
          addFlowScreen(resolveStudioString(tr.to, scope.constants, scopeResolution));
        }
      }
      const explicitRoutes: Array<{ source: string; action: string; target: string }> = [];
      const wildcardRoutes: Array<{ action: string; target: string }> = [];
      for (const tr of resolvedTransitions) {
        if (!isFlowTransition(tr)) continue;
        const action = resolveStudioString(tr.action, scope.constants, scopeResolution);
        const target = resolveStudioString(tr.to, scope.constants, scopeResolution);
        if (!action || !target) continue;
        const sources = resolveFlowTransitionSources(tr.from, scope.constants);
        if (!sources || sources.length === 0 || sources.includes('*')) {
          wildcardRoutes.push({ action, target });
        } else {
          for (const source of sources) {
            explicitRoutes.push({ source, action, target });
          }
        }
      }
      const recordFlowActionBinding = (source: string, action: string, target: string) => {
        const key = JSON.stringify([source, action]);
        const previous = actionTargets.get(key);
        if (!previous) {
          actionTargets.set(key, target);
        } else if (previous !== target) {
          const sourceLabel = source ? `/${source}` : '*';
          const message = localize(
            `AOT 转 C 约束 (E060)：来源屏 ${sourceLabel} 的动作 "${action}" 同时指向 /${previous} 与 /${target}，建议拆分为不同动作名`,
            `AOT C-codegen constraint (E060): action "${action}" from ${sourceLabel} targets both /${previous} and /${target}; split into distinct action names`,
          );
          if (reportedActionConflicts.has(message)) return;
          reportedActionConflicts.add(message);
          diagnostics.push({
            severity: 'warning',
            category: 'compatibility',
            file: filePath,
            path: `screenFlow.${flowId}.transitions`,
            message,
          });
        }
      };
      const claimedInFlow = new Set<string>();
      for (const { source, action, target } of explicitRoutes) {
        recordFlowActionBinding(source, action, target);
        claimedInFlow.add(JSON.stringify([source, action]));
      }
      const wildcardSources = effectiveFlowScreens.length > 0 ? effectiveFlowScreens : [''];
      for (const { action, target } of wildcardRoutes) {
        for (const source of wildcardSources) {
          const key = JSON.stringify([source, action]);
          if (claimedInFlow.has(key)) continue;
          recordFlowActionBinding(source, action, target);
          claimedInFlow.add(key);
        }
      }
    }

    if (flowScopes.length === 0 && !registeredAssets.has(authoredFlow)) {
      checkReferences(scopes[0], listAuthoredScreensInBundle(bundle));
    }
  }

  // Check the loaded document and each scope shipped in the bundle. Resolve each scope's
  // constants independently so bindings from mutually exclusive assets are never combined.
  const hasActiveContext = Boolean(resolution || resolvedDocument);
  const bindingGroups: Array<{ bindings: ProjectBindingEntry[]; scope?: string }> =
    manifestValidation.scopes.map(({ label, assets, constants }) => ({
      scope: label,
      bindings: collectAuthoredBindings(assets, constants),
    }));
  if (hasActiveContext) {
    bindingGroups.unshift({
      bindings: resolvedDocument
        ? listAllBindingsInBundle(bundle, resolution, resolvedDocument)
        : collectAuthoredBindings(
            activeScope?.entries.map(({ asset }) => asset) ?? [],
            activeScope?.constants,
            false,
            resolution,
          ),
    });
  }
  const incompatibleBindingPaths = new Set(
    diagnostics.filter((d) => d.fixKind === 'fix-binding-field').map((d) => d.path),
  );
  const reportedUnsupportedAotBindings = new Set<string>();
  const reportedBindings = new Set<string>();
  for (const { bindings, scope } of bindingGroups) {
    const integerKeys = new Set(
      bindings
        .filter((b) => getAotBindingSubjectType(b.fieldPath) === 'int')
        .map((b) => b.storeKey),
    );
    for (const b of bindings) {
      if (getAotBindingSubjectType(b.fieldPath) === null) {
        const diagPath = `${b.nodePath}.bindings.${b.fieldPath}`;
        const unsupportedId = JSON.stringify([b.nodePath, b.fieldPath]);
        if (
          !incompatibleBindingPaths.has(diagPath) &&
          !reportedUnsupportedAotBindings.has(unsupportedId)
        ) {
          reportedUnsupportedAotBindings.add(unsupportedId);
          diagnostics.push({
            severity: 'warning',
            category: 'compatibility',
            file: `screens/${b.screenId}.json`,
            path: diagPath,
            screenId: b.screenId,
            nodePath: b.nodePath,
            message: localize(
              `AOT 转 C 约束 (E030)${scope ? ` [${scope}]` : ''}：节点 "${b.nodeId}" 的绑定字段 "${b.fieldPath}" 仅在运行时可用，原生代码生成器 (jsonui_codegen) 暂不支持该字段`,
              `AOT C-codegen constraint (E030)${scope ? ` [${scope}]` : ''}: binding field "${b.fieldPath}" on node "${b.nodeId}" works at runtime, but native codegen (jsonui_codegen) does not support it`,
            ),
          });
        }
        continue;
      }
      if (!integerKeys.has(b.storeKey) || getAotBindingSubjectType(b.fieldPath) !== 'string')
        continue;
      const identity = JSON.stringify([b.nodePath, b.fieldPath, b.storeKey]);
      if (reportedBindings.has(identity)) continue;
      reportedBindings.add(identity);
      const suggested = deriveCompanionTextBindingKey(b.storeKey);
      diagnostics.push({
        severity: 'warning',
        category: 'compatibility',
        file: `screens/${b.screenId}.json`,
        path: `${b.nodePath}.bindings.${b.fieldPath}`,
        screenId: b.screenId,
        nodePath: b.nodePath,
        // Repair targets are resolved against the current canvas. A scope-only
        // conflict may have that same node path in a different screen definition.
        ...(!hasActiveContext || !scope
          ? { fixKind: 'split-aot-binding-key' as const, fixToken: b.fieldPath }
          : {}),
        message: localize(
          `AOT 转 C 约束 (E031)${scope ? ` [${scope}]` : ''}：变量 "${b.storeKey}" 同时绑定了数值/布尔与文字字段，建议将文字改绑为 "${suggested}"（本地预览会自动跟随 "${b.storeKey}" 联动）`,
          `AOT C-codegen constraint (E031)${scope ? ` [${scope}]` : ''}: storeKey "${b.storeKey}" binds both numeric/boolean and text fields; rebind the text field to "${suggested}" (Studio preview will auto-sync it with "${b.storeKey}")`,
        ),
      });
    }
  }

  return diagnostics;
}

export function repairNodeFontToZhInBundle(
  bundle: JsonUiPackageBundle,
  nodePath: string,
): JsonUiPackageBundle {
  return updateNodeInBundle(bundle, nodePath, (node) => ({
    ...node,
    style: patchStyleObject(node.style, { font: '${font.zh_CN}' }),
  }));
}

export interface ColorTokenUsage {
  tokenRef: string;
  location: string;
  screenId?: string;
  nodePath?: string;
  nodeId: string;
  prop: string;
}

export function listColorTokenUsagesInBundle(
  bundle: JsonUiPackageBundle,
): Map<string, ColorTokenUsage[]> {
  const usageMap = new Map<string, ColorTokenUsage[]>();
  const addUsage = (ref: string, entry: Omit<ColorTokenUsage, 'tokenRef'>) => {
    const list = usageMap.get(ref) ?? [];
    list.push({ tokenRef: ref, ...entry });
    usageMap.set(ref, list);
  };

  const scanStyleObj = (
    style: Record<string, unknown> | undefined,
    meta: { location: string; screenId?: string; nodePath?: string; nodeId: string },
    prefix: string,
  ) => {
    if (!style || typeof style !== 'object') return;
    for (const [k, v] of Object.entries(style)) {
      if (typeof v === 'string' && /^\$\{constant\.colors\.[^}]+\}$/.test(v.trim())) {
        addUsage(v.trim(), { ...meta, prop: `${prefix}.${k}` });
      }
    }
  };

  const walkNode = (node: JsonUiNode, screenId: string | undefined, nodePath: string) => {
    const meta = {
      location: nodePath,
      screenId,
      nodePath: screenId ? nodePath : undefined,
      nodeId: node.id || node.type,
    };
    scanStyleObj(node.style as unknown as Record<string, unknown> | undefined, meta, 'style');
    if (node.stateStyles) {
      for (const [st, stStyle] of Object.entries(node.stateStyles)) {
        scanStyleObj(
          stStyle as unknown as Record<string, unknown> | undefined,
          meta,
          `stateStyles.${st}`,
        );
      }
    }
    if (node.partStyles) {
      for (const [part, pObj] of Object.entries(node.partStyles)) {
        scanStyleObj(
          pObj?.style as unknown as Record<string, unknown> | undefined,
          meta,
          `partStyles.${part}.style`,
        );
      }
    }
    if (node.overrides && typeof node.overrides === 'object') {
      for (const [rk, ov] of Object.entries(node.overrides)) {
        if (ov && typeof ov === 'object') {
          scanStyleObj(
            (ov as { style?: Record<string, unknown> }).style,
            meta,
            `overrides[${rk}].style`,
          );
        }
      }
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) {
        walkNode(ch, screenId, `${nodePath}/${ch.id || 'unnamed'}`);
      }
    }
  };

  for (const { screen } of listScreensInBundle(bundle)) {
    const rootNode = screen.node ?? (screen as unknown as JsonUiNode);
    walkNode(rootNode, screen.id, `/${screen.id}`);
  }
  for (const tpl of listTemplatesInBundle(bundle)) {
    walkNode(tpl.asset.node, undefined, `templates/${tpl.id}`);
  }
  for (const [filePath, raw] of Object.entries(bundle.files)) {
    if (raw && typeof raw === 'object' && (raw as { type?: string }).type === 'styleSet') {
      const styles = (
        raw as {
          styles?: Record<string, Record<string, unknown> & { style?: Record<string, unknown> }>;
        }
      ).styles;
      if (styles && typeof styles === 'object') {
        for (const [sName, sSet] of Object.entries(styles)) {
          if (!sSet || typeof sSet !== 'object') continue;
          scanStyleObj(sSet, { location: `${filePath} (${sName})`, nodeId: sName }, 'style');
          if (sSet.style && typeof sSet.style === 'object') {
            scanStyleObj(
              sSet.style,
              { location: `${filePath} (${sName})`, nodeId: sName },
              'style',
            );
          }
        }
      }
    }
  }

  return usageMap;
}

export function batchApplyStyleColorInBundle(
  bundle: JsonUiPackageBundle,
  targetPaths: string[],
  prop: 'bgColor' | 'textColor' | 'borderColor',
  colorValue: string,
  resolution?: CanvasResolution,
): { bundle: JsonUiPackageBundle; updatedCount: number } {
  const byScreen = new Map<string, string[]>();
  for (const path of targetPaths) {
    const segments = path.split('/').filter(Boolean);
    if (!segments.length) continue;
    const paths = byScreen.get(segments[0]) ?? [];
    paths.push('/' + segments.join('/'));
    byScreen.set(segments[0], paths);
  }
  let working = bundle;
  let updatedCount = 0;
  for (const [screenId, paths] of byScreen) {
    const draft = screenDraftForEdit(working, screenId, resolution);
    const result = batchApplyStyleColorOnScreen(draft.bundle, paths, prop, colorValue, resolution);
    if (!result.updatedCount) continue;
    working = draft.commit(result.bundle);
    updatedCount += result.updatedCount;
  }
  return { bundle: working, updatedCount };
}

function batchApplyStyleColorOnScreen(
  bundle: JsonUiPackageBundle,
  targetPaths: string[],
  prop: 'bgColor' | 'textColor' | 'borderColor',
  colorValue: string,
  resolution?: CanvasResolution,
) {
  let working = bundle;
  let updatedCount = 0;
  for (const p of targetPaths) {
    const node = findNodeInBundle(working, p);
    if (!node) continue;
    if (node.type === 'templateRef') {
      working = updateTemplateOverrideOnScreen(working, p, '.', {
        style: { [prop]: colorValue },
      }, resolution);
      updatedCount++;
    } else if (prop === 'textColor' && node.type === 'button' && Array.isArray(node.children)) {
      const lbl = node.children.find((c) => c.type === 'label' && c.id);
      if (lbl && lbl.id) {
        working = updateNodeInBundle(working, `${p}/${lbl.id}`, (ln) => ({
          ...ln,
          style: patchStyleObject(ln.style, { textColor: colorValue }),
        }));
        updatedCount++;
      }
    } else {
      working = updateNodeInBundle(working, p, (n) => ({
        ...n,
        style: patchStyleObject(n.style, { [prop]: colorValue }),
      }));
      updatedCount++;
    }
  }
  return { bundle: working, updatedCount };
}

export function repairMissingConstantRefInBundle(
  bundle: JsonUiPackageBundle,
  nodePath: string,
  badToken: string,
  fallbackValue = '#090E17',
): JsonUiPackageBundle {
  const replaceDeep = (val: unknown): unknown => {
    if (typeof val === 'string') {
      return val === badToken ? fallbackValue : val.split(badToken).join(fallbackValue);
    }
    if (Array.isArray(val)) return val.map(replaceDeep);
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        out[k] = k === 'children' ? v : replaceDeep(v);
      }
      return out;
    }
    return val;
  };
  return updateNodeInBundle(bundle, nodePath, (node) => replaceDeep(node) as JsonUiNode);
}

export interface OverflowRepairOption {
  id:
    | 'match-width'
    | 'match-height'
    | 'fit-width'
    | 'fit-height'
    | 'shift-in-bounds'
    | 'reduce-parent-padding';
  label: string;
  detail: string;
  previewBox: { x: number; y: number; width: number; height: number };
  apply: (b: JsonUiPackageBundle) => JsonUiPackageBundle;
}

export function computeOverflowRepairOptions(
  bundle: JsonUiPackageBundle,
  ov: OverflowFrameInfo,
  frames: WasmResolvedFrame[],
  canvasWidth: number,
  canvasHeight: number,
  density = 1,
  resolution?: CanvasResolution,
): OverflowRepairOption[] {
  const targetNode = findNodeInBundle(bundle, ov.path, resolution);
  if (!targetNode) return [];

  const targetFrame = frames.find((f) => f.path === ov.path) ?? null;
  const segments = ov.path.split('/').filter(Boolean);
  const parentPath =
    targetFrame?.parentPath || (segments.length > 1 ? `/${segments.slice(0, -1).join('/')}` : '');
  const parentFrame = parentPath ? (frames.find((f) => f.path === parentPath) ?? null) : null;
  const parentNode = parentPath ? findNodeInBundle(bundle, parentPath, resolution) : null;

  const templates = resolution
    ? listActiveTemplatesInBundle(bundle, resolution)
    : listTemplatesInBundle(bundle);
  const templatesById = new Map(templates.map((t) => [t.id, t.asset]));
  const pl = readEffectivePlacementForMove(targetNode, templatesById, true);
  if (!pl) return [];

  const safeLeft = parentFrame ? Math.max(0, parentFrame.contentX) : 0;
  const safeTop = parentFrame ? Math.max(0, parentFrame.contentY) : 0;
  const safeRight = parentFrame
    ? Math.min(canvasWidth, parentFrame.contentX + parentFrame.contentWidth)
    : canvasWidth;
  const safeBottom = parentFrame
    ? Math.min(canvasHeight, parentFrame.contentY + parentFrame.contentHeight)
    : canvasHeight;
  const availContentW = Math.max(24, safeRight - safeLeft);
  const availContentH = Math.max(20, safeBottom - safeTop);

  const options: OverflowRepairOption[] = [];

  // 1. Switch to fill parent width/height (match)
  if ((ov.overflowRight > 0 || ov.overflowLeft > 0) && String(pl.width ?? '') !== 'match') {
    const needResetX =
      (pl.mode === 'absolute' || (!pl.mode && parentFrame?.layoutType === 'none')) &&
      (targetFrame?.localX ?? 0) !== 0;
    options.push({
      id: 'match-width',
      label: localize('改为宽铺满 (match)', 'Fill width (match)'),
      detail: `width: ${String(pl.width ?? `${ov.width}px`)} → match${needResetX ? ', x → 0dp' : ''}`,
      previewBox: { x: safeLeft, y: ov.y, width: availContentW, height: ov.height },
      apply: (b) =>
        updateNodeInBundle(b, ov.path, (n) => {
          const curPl = readEffectivePlacementForMove(n, templatesById) ?? {};
          return writeNodePlacementRespectingTemplateRef(n, {
            ...curPl,
            width: 'match',
            ...(needResetX ? { x: '0dp' } : {}),
          });
        }),
    });
  } else if ((ov.overflowBottom > 0 || ov.overflowTop > 0) && String(pl.height ?? '') !== 'match') {
    const needResetY =
      (pl.mode === 'absolute' || (!pl.mode && parentFrame?.layoutType === 'none')) &&
      (targetFrame?.localY ?? 0) !== 0;
    options.push({
      id: 'match-height',
      label: localize('改为高铺满 (match)', 'Fill height (match)'),
      detail: `height: ${String(pl.height ?? `${ov.height}px`)} → match${needResetY ? ', y → 0dp' : ''}`,
      previewBox: { x: ov.x, y: safeTop, width: ov.width, height: availContentH },
      apply: (b) =>
        updateNodeInBundle(b, ov.path, (n) => {
          const curPl = readEffectivePlacementForMove(n, templatesById) ?? {};
          return writeNodePlacementRespectingTemplateRef(n, {
            ...curPl,
            height: 'match',
            ...(needResetY ? { y: '0dp' } : {}),
          });
        }),
    });
  }

  // 2. Resize width / height to fit remaining container space
  if (ov.overflowRight > 0) {
    const maxFitW = Math.max(24, Math.round(safeRight - Math.max(safeLeft, ov.x)));
    if (maxFitW < ov.width) {
      options.push({
        id: 'fit-width',
        label: localize(`调整宽度为 ${maxFitW}dp`, `Resize width to ${maxFitW}dp`),
        detail: `width: ${ov.width}px → ${maxFitW}dp`,
        previewBox: {
          x: Math.max(safeLeft, ov.x),
          y: ov.y,
          width: maxFitW,
          height: ov.height,
        },
        apply: (b) =>
          updateNodeInBundle(b, ov.path, (n) => {
            const curPl = readEffectivePlacementForMove(n, templatesById) ?? {};
            return writeNodePlacementRespectingTemplateRef(n, {
              ...curPl,
              width: formatScalarPreservingUnit(maxFitW, curPl.width ?? '1dp', density),
            });
          }),
      });
    }
  } else if (ov.overflowBottom > 0) {
    const maxFitH = Math.max(20, Math.round(safeBottom - Math.max(safeTop, ov.y)));
    if (maxFitH < ov.height) {
      options.push({
        id: 'fit-height',
        label: localize(`调整高度为 ${maxFitH}dp`, `Resize height to ${maxFitH}dp`),
        detail: `height: ${ov.height}px → ${maxFitH}dp`,
        previewBox: {
          x: ov.x,
          y: Math.max(safeTop, ov.y),
          width: ov.width,
          height: maxFitH,
        },
        apply: (b) =>
          updateNodeInBundle(b, ov.path, (n) => {
            const curPl = readEffectivePlacementForMove(n, templatesById) ?? {};
            return writeNodePlacementRespectingTemplateRef(n, {
              ...curPl,
              height: formatScalarPreservingUnit(maxFitH, curPl.height ?? '1dp', density),
            });
          }),
      });
    }
  }

  // 3. Shift position back inside parent bounds (when node fits inside parent in free layout)
  if (
    parentFrame?.layoutType === 'none' &&
    targetFrame &&
    ov.width <= availContentW &&
    ov.height <= availContentH
  ) {
    const clampedX = Math.max(
      0,
      Math.min(targetFrame.localX, Math.round(availContentW - ov.width)),
    );
    const clampedY = Math.max(
      0,
      Math.min(targetFrame.localY, Math.round(availContentH - ov.height)),
    );
    if (clampedX !== targetFrame.localX || clampedY !== targetFrame.localY) {
      options.push({
        id: 'shift-in-bounds',
        label: localize('调整坐标挪回安全区', 'Move back into safe bounds'),
        detail: `x: ${targetFrame.localX} → ${clampedX}dp, y: ${targetFrame.localY} → ${clampedY}dp`,
        previewBox: {
          x: safeLeft + clampedX,
          y: safeTop + clampedY,
          width: ov.width,
          height: ov.height,
        },
        apply: (b) =>
          updateNodeInBundle(b, ov.path, (n) => {
            const curPl = readEffectivePlacementForMove(n, templatesById) ?? {};
            return writeNodePlacementRespectingTemplateRef(n, {
              ...curPl,
              mode: curPl.mode ?? 'absolute',
              x: formatScalarPreservingUnit(clampedX, curPl.x ?? '1dp', density),
              y: formatScalarPreservingUnit(clampedY, curPl.y ?? '1dp', density),
            });
          }),
      });
    }
  }

  // 4. Reduce parent padding if parent padding > 6px
  if (parentNode && parentPath) {
    const padPx = parseScalarPx(parentNode.style?.padding, density) ?? 0;
    const padSides = [
      parseScalarPx(parentNode.style?.paddingLeft, density),
      parseScalarPx(parentNode.style?.paddingRight, density),
      parseScalarPx(parentNode.style?.paddingTop, density),
      parseScalarPx(parentNode.style?.paddingBottom, density),
    ].some((v) => v !== null && v > 6);
    if (padPx > 6 || padSides) {
      options.push({
        id: 'reduce-parent-padding',
        label: localize('修改父边距 (padding → 6dp)', 'Reduce parent padding (→ 6dp)'),
        detail: `${parentNode.id}.style.padding → 6dp`,
        previewBox: {
          x: Math.max(0, ov.x - Math.max(0, Math.round(padPx - 6))),
          y: Math.max(0, ov.y - Math.max(0, Math.round(padPx - 6))),
          width: ov.width,
          height: ov.height,
        },
        apply: (b) =>
          updateNodeInBundle(b, parentPath, (pn) => ({
            ...pn,
            style: patchStyleObject(pn.style, {
              padding: '6dp',
              paddingLeft: undefined,
              paddingRight: undefined,
              paddingTop: undefined,
              paddingBottom: undefined,
            }),
          })),
      });
    }
  }

  return options.slice(0, 4);
}

export interface ScreenAnimationEntry {
  nodePath: string;
  nodeId: string;
  nodeType: string;
  animation: JsonUiAnimation;
}

export function listScreenAnimationsInBundle(
  bundle: JsonUiPackageBundle,
  screenId: string,
  resolution?: CanvasResolution,
): ScreenAnimationEntry[] {
  const screen = resolution
    ? resolveStudioAsset(bundle, 'viewScreen', screenId, resolution, { omitAmbiguous: true })?.asset
    : listScreensInBundle(bundle).find((entry) => entry.screen.id === screenId)?.screen;
  if (!screen) return [];
  const results: ScreenAnimationEntry[] = [];
  const walk = (node: JsonUiNode, nodePath: string) => {
    if (Array.isArray(node.animations)) {
      for (const anim of node.animations) {
        results.push({
          nodePath,
          nodeId: node.id || node.type,
          nodeType: node.type,
          animation: anim,
        });
      }
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) {
        walk(ch, `${nodePath}/${ch.id || 'unnamed'}`);
      }
    }
  };
  const rootNode = screen.node ?? (screen as unknown as JsonUiNode);
  walk(rootNode, `/${screenId}`);
  return results;
}

export type ScreenStaggerPresetStyle = 'fade' | 'pop' | 'slide';

/**
 * Applies a staggered entrance choreography (`trigger: "mount"`) across all direct visible
 * non-templateRef children of a screen, replacing any previous `stagger_in` animation cleanly.
 */
export function applyStaggerEntranceToScreen(
  bundle: JsonUiPackageBundle,
  screenId: string,
  style: ScreenStaggerPresetStyle,
  frameByPath: Map<string, WasmResolvedFrame>,
  stepDelayMs = 70,
): { bundle: JsonUiPackageBundle; animatedCount: number; totalDurationMs: number } {
  const screenEntry = listScreensInBundle(bundle).find((s) => s.screen.id === screenId);
  if (!screenEntry) return { bundle, animatedCount: 0, totalDurationMs: 0 };

  const rootLayoutType =
    screenEntry.screen.node?.layout?.type ?? screenEntry.screen.layout?.type ?? 'none';
  let animatedCount = 0;
  let maxEndMs = 0;

  const nextBundle = updateNodeInBundle(bundle, `/${screenId}`, (rootNode) => {
    const children = Array.isArray(rootNode.children) ? rootNode.children : [];
    let order = 0;
    const nextChildren = children.map((child) => {
      if (child.commonProps?.hidden || child.type === 'templateRef' || !child.id) {
        return child;
      }
      const childPath = `/${screenId}/${child.id}`;
      const delay = order * stepDelayMs;
      order += 1;
      animatedCount += 1;

      const existing = (child.animations ?? []).filter(
        (a) => a.id !== 'stagger_in' && a.id !== 'stagger_fade',
      );
      const added: JsonUiAnimation[] = [];

      if (style === 'pop') {
        added.push(
          {
            id: 'stagger_in',
            trigger: 'mount',
            property: 'scale',
            fromMode: 'absolute',
            from: 218,
            toMode: 'absolute',
            to: 256,
            duration: 340,
            delay,
            easing: 'overshoot',
            repeat: 0,
            playback: false,
          },
          {
            id: 'stagger_fade',
            trigger: 'mount',
            property: 'opacity',
            fromMode: 'absolute',
            from: 0,
            toMode: 'absolute',
            to: 255,
            duration: 240,
            delay,
            easing: 'easeOut',
            repeat: 0,
            playback: false,
          },
        );
        maxEndMs = Math.max(maxEndMs, delay + 340);
      } else if (style === 'slide') {
        const frame = frameByPath.get(childPath);
        if (rootLayoutType === 'none' && frame) {
          added.push(
            {
              id: 'stagger_in',
              trigger: 'mount',
              property: 'y',
              fromMode: 'absolute',
              from: Math.round(frame.localY + 24),
              toMode: 'absolute',
              to: Math.round(frame.localY),
              duration: 340,
              delay,
              easing: 'easeOut',
              repeat: 0,
              playback: false,
            },
            {
              id: 'stagger_fade',
              trigger: 'mount',
              property: 'opacity',
              fromMode: 'absolute',
              from: 0,
              toMode: 'absolute',
              to: 255,
              duration: 260,
              delay,
              easing: 'easeOut',
              repeat: 0,
              playback: false,
            },
          );
          maxEndMs = Math.max(maxEndMs, delay + 340);
        } else {
          added.push(
            {
              id: 'stagger_in',
              trigger: 'mount',
              property: 'scale',
              fromMode: 'absolute',
              from: 234,
              toMode: 'absolute',
              to: 256,
              duration: 320,
              delay,
              easing: 'easeOut',
              repeat: 0,
              playback: false,
            },
            {
              id: 'stagger_fade',
              trigger: 'mount',
              property: 'opacity',
              fromMode: 'absolute',
              from: 0,
              toMode: 'absolute',
              to: 255,
              duration: 280,
              delay,
              easing: 'easeOut',
              repeat: 0,
              playback: false,
            },
          );
          maxEndMs = Math.max(maxEndMs, delay + 320);
        }
      } else {
        added.push({
          id: 'stagger_in',
          trigger: 'mount',
          property: 'opacity',
          fromMode: 'absolute',
          from: 0,
          toMode: 'absolute',
          to: 255,
          duration: 300,
          delay,
          easing: 'easeOut',
          repeat: 0,
          playback: false,
        });
        maxEndMs = Math.max(maxEndMs, delay + 300);
      }

      return {
        ...child,
        animations: [...existing, ...added],
      };
    });

    return { ...rootNode, children: nextChildren };
  });

  return { bundle: nextBundle, animatedCount, totalDurationMs: maxEndMs };
}

export function collectOutOfBoundsFrames(
  frames: WasmResolvedFrame[],
  canvasWidth: number,
  canvasHeight: number,
): OverflowFrameInfo[] {
  const list: OverflowFrameInfo[] = [];
  for (const f of frames) {
    if (!f.parentPath) continue; // skip root screen itself
    const overflowLeft = Math.max(0, -f.x);
    const overflowTop = Math.max(0, -f.y);
    const overflowRight = Math.max(0, f.x + f.width - canvasWidth);
    const overflowBottom = Math.max(0, f.y + f.height - canvasHeight);
    if (overflowLeft > 0 || overflowTop > 0 || overflowRight > 0 || overflowBottom > 0) {
      list.push({
        path: f.path,
        id: f.id,
        type: f.type,
        x: f.x,
        y: f.y,
        width: f.width,
        height: f.height,
        overflowLeft,
        overflowTop,
        overflowRight,
        overflowBottom,
      });
    }
  }
  return list;
}

export function findActionSourcesInBundle(
  bundle: JsonUiPackageBundle,
  resolution?: CanvasResolution,
): Map<string, ActionSourceMeta[]> {
  const map = new Map<string, ActionSourceMeta[]>();
  const screens = resolution
    ? listResolvedStudioAssets(bundle, 'viewScreen', resolution).map(({ asset }) => asset)
    : new Set(listAuthoredScreensInBundle(bundle));
  for (const screen of screens) {
    const walk = (node: JsonUiNode, nodePath: string) => {
      const labelChild = Array.isArray(node.children)
        ? node.children.find((c) => c.type === 'label' && typeof c.labelProps?.text === 'string')
        : undefined;
      const labelText = node.labelProps?.text ?? labelChild?.labelProps?.text;
      if (Array.isArray(node.events)) {
        for (const ev of node.events) {
          const act = typeof ev?.action === 'string' ? ev.action.trim() : '';
          if (!act) continue;
          const prev = map.get(act) ?? [];
          prev.push({
            action: act,
            screenId: screen.id,
            nodePath,
            nodeId: node.id || 'unnamed',
            nodeType: node.type,
            ...(labelText ? { labelText } : {}),
          });
          map.set(act, prev);
        }
      }
      if (node.type === 'templateRef' && node.overrides && typeof node.overrides === 'object') {
        for (const [key, ovRaw] of Object.entries(node.overrides)) {
          if (key.startsWith('/')) continue;
          const relativePath = normalizeTemplateOverridePath(key);
          const isRoot = relativePath === '.';
          const ovEvents =
            ovRaw && typeof ovRaw === 'object' ? (ovRaw as { events?: unknown }).events : undefined;
          if (!Array.isArray(ovEvents)) continue;
          for (const ev of ovEvents) {
            const act =
              ev && typeof (ev as { action?: unknown }).action === 'string'
                ? String((ev as { action: string }).action).trim()
                : '';
            if (!act) continue;
            const prev = map.get(act) ?? [];
            prev.push({
              action: act,
              screenId: screen.id,
              nodePath: isRoot ? nodePath : `${nodePath}/${relativePath}`,
              nodeId: (isRoot ? node.id : relativePath.split('/').at(-1)) || 'unnamed',
              nodeType: node.type,
              ...(labelText ? { labelText } : {}),
            });
            map.set(act, prev);
          }
        }
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) {
          walk(ch, `${nodePath}/${ch.id || 'unnamed'}`);
        }
      }
    };
    const rootChildren = screen.node?.children ?? screen.children ?? [];
    for (const ch of rootChildren) {
      walk(ch, `/${screen.id}/${ch.id || 'unnamed'}`);
    }
  }
  return map;
}

export function serializeBundleForExport(
  bundle: JsonUiPackageBundle,
  studioMeta?: StudioSidecarMeta,
): string {
  const serializedBinary: Record<string, string> = {};
  if (bundle.binaryAssets) {
    for (const [k, v] of Object.entries(bundle.binaryAssets)) {
      serializedBinary[k] = typeof v === 'string' ? v : uint8ArrayToBase64(v);
    }
  }
  return JSON.stringify(
    {
      packageVersion: '1.0.0',
      files: bundle.files,
      ...(Object.keys(serializedBinary).length > 0 ? { binaryAssets: serializedBinary } : {}),
      ...(studioMeta ? { studioMeta } : {}),
    },
    null,
    2,
  );
}

export function importJsonUiPayload(rawText: string): JsonUiPackageBundle {
  const parsed = JSON.parse(rawText) as Record<string, unknown>;
  if (parsed && typeof parsed === 'object' && parsed.files && typeof parsed.files === 'object') {
    const binaryAssets: Record<string, Uint8Array | string> | undefined =
      parsed.binaryAssets && typeof parsed.binaryAssets === 'object'
        ? Object.fromEntries(
            Object.entries(parsed.binaryAssets as Record<string, string>).map(([k, v]) => [
              k,
              typeof v === 'string' ? base64ToUint8Array(v) : v,
            ]),
          )
        : undefined;
    return {
      files: parsed.files as Record<string, unknown>,
      ...(binaryAssets ? { binaryAssets } : {}),
    };
  }

  if (parsed && typeof parsed === 'object' && parsed.type === 'viewScreen') {
    const screenId = typeof parsed.id === 'string' && parsed.id ? parsed.id : 'imported_screen';
    const screenFile = `screens/${screenId}.json`;
    return {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: [screenFile, 'flows/main.json'],
        },
        [screenFile]: { ...parsed, id: screenId },
        'flows/main.json': {
          type: 'screenFlow',
          id: 'main',
          screens: [screenId],
          initial: screenId,
          transitions: [],
        },
      },
    };
  }

  throw new Error(
    localize(
      '不支持的 JSON 格式：请导入包含 files 映射的 Brookesia JSON UI Bundle，或顶层 type="viewScreen" 的单屏幕 JSON。',
      'Unsupported JSON format: import a Brookesia JSON UI Bundle with a files map, or a single-screen JSON with top-level type="viewScreen".',
    ),
  );
}
