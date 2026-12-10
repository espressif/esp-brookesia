import type {
  JsonUiImageEntry,
  JsonUiPackageBundle,
  JsonUiScreenAsset,
  JsonUiScreenFlow,
  JsonUiTemplateAsset,
  StudioSidecarMeta,
} from '../ir/types.ts';

export type CanvasResolution = StudioSidecarMeta['canvasResolution'];
type StudioAsset = JsonUiScreenAsset | JsonUiTemplateAsset | JsonUiScreenFlow;
export type AssetLocation = ({ filePath: string } | { assetIndex: number }) & {
  variantIndex?: number;
  authoredId?: string;
};
export type ResolvedStudioAsset<Asset = StudioAsset> = { asset: Asset; location: AssetLocation };
type AssetResolutionOptions = {
  omitAmbiguous?: boolean;
  loadedAssetIds?: readonly string[];
};
type Manifest = {
  assets?: unknown[];
  variants?: Array<{ id?: string; assets?: unknown[]; when?: unknown }>;
};

type ExpressionNumber = { value: number; unit: '' | 'dp' };
type ExpressionScalar = ExpressionNumber | string | boolean;

const operatorPrecedence = [
  ['||'],
  ['&&'],
  ['==', '!=', '<', '<=', '>', '>='],
  ['+', '-'],
  ['*', '/', '%'],
];
const utf8Encoder = new TextEncoder();

function evaluateBinary(
  operator: string,
  left: ExpressionScalar,
  right: ExpressionScalar,
): ExpressionScalar | undefined {
  if (operator === '&&' || operator === '||') {
    if (typeof left !== 'boolean' || typeof right !== 'boolean') return undefined;
    return operator === '&&' ? left && right : left || right;
  }
  if (operatorPrecedence[2].includes(operator)) {
    if (typeof left === 'object' && typeof right === 'object') {
      if (left.unit !== right.unit) return undefined;
      return compareScalars(operator, left.value, right.value);
    }
    if (typeof left === 'boolean' && typeof right === 'boolean') {
      if (operator === '==') return left === right;
      if (operator === '!=') return left !== right;
    }
    if (typeof left === 'string' && typeof right === 'string') {
      if (operator === '==' || operator === '!=') return compareScalars(operator, left, right);
      // The SDK orders UTF-8 bytes. JavaScript orders UTF-16 code units.
      const leftBytes = utf8Encoder.encode(left);
      const rightBytes = utf8Encoder.encode(right);
      const sharedLength = Math.min(leftBytes.length, rightBytes.length);
      for (let index = 0; index < sharedLength; index++) {
        if (leftBytes[index] !== rightBytes[index]) {
          return compareScalars(operator, leftBytes[index], rightBytes[index]);
        }
      }
      return compareScalars(operator, leftBytes.length, rightBytes.length);
    }
    return undefined;
  }
  if (typeof left !== 'object' || typeof right !== 'object') return undefined;
  let unit = left.unit;
  let value: number;
  switch (operator) {
    case '+':
    case '-':
      if (left.unit !== right.unit) return undefined;
      value = operator === '+' ? left.value + right.value : left.value - right.value;
      break;
    case '*':
      if (left.unit && right.unit) return undefined;
      unit = left.unit || right.unit;
      value = left.value * right.value;
      break;
    case '/':
      if (right.unit || Math.abs(right.value) < 0.000001) return undefined;
      value = left.value / right.value;
      break;
    case '%':
      if (right.unit || right.value === 0) return undefined;
      value = left.value % right.value;
      break;
    default:
      return undefined;
  }
  return Number.isFinite(value) ? { value, unit } : undefined;
}

function compareScalars(operator: string, left: number | string, right: number | string): boolean {
  switch (operator) {
    case '==':
      return left === right;
    case '!=':
      return left !== right;
    case '<':
      return left < right;
    case '<=':
      return left <= right;
    case '>':
      return left > right;
    case '>=':
      return left >= right;
    default:
      return false;
  }
}

function tokenizeExpression(expression: string): string[] | undefined {
  const tokens: string[] = [];
  const tokenPattern =
    /\s*("(?:[^"\\]|\\[\s\S])*"|\$\{(?:env\.\w+|constant\.[^{}]+)\}|(?:\d+(?:\.\d*)?|\.\d+)(?:dp)?|true\b|false\b|&&|\|\||==|!=|<=|>=|[()+\-*/%!<>])/y;
  const input = expression.trim();
  while (tokenPattern.lastIndex < input.length) {
    const match = tokenPattern.exec(input);
    if (!match) return undefined;
    tokens.push(match[1]);
  }
  return tokens;
}

function evaluateExpression(
  tokens: readonly string[],
  environment?: ReadonlyMap<string, ExpressionScalar | undefined>,
  constants?: Record<string, unknown>,
): ExpressionScalar | undefined {
  let index = 0;

  function parseOperand(depth: number): ExpressionScalar | undefined {
    const token = tokens[index++];
    if (depth > 128 || token === undefined) return undefined;
    if (token === '(') {
      const result = parseExpression(0, depth + 1);
      return tokens[index++] === ')' ? result : undefined;
    }
    if (token === '+' || token === '-' || token === '!') {
      const operand = parseOperand(depth + 1);
      if (token === '!') return typeof operand === 'boolean' ? !operand : undefined;
      if (typeof operand !== 'object') return undefined;
      return token === '-' ? { ...operand, value: -operand.value } : operand;
    }
    if (token === 'true' || token === 'false') return token === 'true';
    if (token.startsWith('"')) return token.slice(1, -1).replace(/\\([\s\S])/g, '$1');
    if (token.startsWith('${env.')) return environment?.get(token.slice(6, -1));
    if (token.startsWith('${constant.')) {
      if (!constants) return undefined;
      const value = resolveStudioConstant(token, constants);
      if (typeof value === 'boolean') return value;
      if (typeof value === 'number') return { value, unit: '' };
      if (typeof value !== 'string') return undefined;
      // The SDK treats numeric text referenced by an expression as a number.
      const numeric = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(dp)?$/.exec(value.trim());
      return numeric ? { value: Number(numeric[1]), unit: numeric[2] ? 'dp' : '' } : value;
    }
    const unit = token.endsWith('dp') ? 'dp' : '';
    const value = Number(unit ? token.slice(0, -2) : token);
    return Number.isFinite(value) ? { value, unit } : undefined;
  }

  function parseExpression(level: number, depth: number): ExpressionScalar | undefined {
    const operators = operatorPrecedence[level];
    if (!operators) return parseOperand(depth);
    let left = parseExpression(level + 1, depth);
    while (left !== undefined && operators.includes(tokens[index])) {
      const operator = tokens[index++];
      const right = parseExpression(level + 1, depth);
      if (right === undefined) return undefined;
      left = evaluateBinary(operator, left, right);
      // The SDK consumes one comparison per expression.
      if (level === 2) break;
    }
    return left;
  }

  const result = parseExpression(0, 0);
  return index === tokens.length ? result : undefined;
}

function expressionTokens(value: unknown) {
  const expression = typeof value === 'string' && /^\$\{expr\(([\s\S]+)\)\}$/.exec(value)?.[1];
  return expression ? tokenizeExpression(expression) : undefined;
}

function getExpressionEnvironment(resolution: CanvasResolution) {
  // Mirror the environment supplied by studio_kernel.cpp.
  const floatDensity = Math.fround(resolution.density);
  const density = floatDensity > 0 ? floatDensity : 1;
  const widthPx = Math.trunc(resolution.width);
  const heightPx = Math.trunc(resolution.height);
  const toDp = (pixels: number) => {
    const dp = pixels / (density < Math.fround(0.000001) ? 1 : density);
    if (dp < 0.0001 || dp >= 1_000_000) return undefined;
    // The runtime formats dp with six significant digits. Leave ties unresolved if
    // the C++ stream and JavaScript rounding rules could produce different values.
    const margin = dp * Number.EPSILON;
    const low = Number((dp - margin).toPrecision(6));
    const high = Number((dp + margin).toPrecision(6));
    return low === high ? { value: low, unit: 'dp' as const } : undefined;
  };
  const unitless = (value: number): ExpressionNumber => ({ value, unit: '' });
  return new Map<string, ExpressionScalar | undefined>([
    ['widthPx', unitless(widthPx)],
    ['heightPx', unitless(heightPx)],
    ['widthDp', toDp(widthPx)],
    ['heightDp', toDp(heightPx)],
    ['density', unitless(density)],
    ['fontScale', unitless(1)],
    ['language', 'zh_CN'],
    ['theme', 'default'],
  ]);
}

function matchVariant(when: unknown, resolution: CanvasResolution): boolean | undefined {
  if (when === undefined) return true;
  const tokens = expressionTokens(when);
  const matched = tokens && evaluateExpression(tokens, getExpressionEnvironment(resolution));
  return typeof matched === 'boolean' ? matched : undefined;
}

export function normalizeAssetPath(path: string): string | undefined {
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '..') {
      if (segments.length === 0) return undefined;
      segments.pop();
    } else if (segment && segment !== '.') {
      segments.push(segment);
    }
  }
  return segments.join('/');
}

export function listManifestAssets(bundle: JsonUiPackageBundle, resolution?: CanvasResolution) {
  const manifest = bundle.files['root.json'] as Manifest | undefined;
  const filePaths = new Map<string, string>();
  for (const path of Object.keys(bundle.files)) {
    const normalized = normalizeAssetPath(path);
    if (normalized) filePaths.set(normalized, path);
  }
  const entries: Array<{ asset: unknown; location: AssetLocation; confirmed: boolean }> = [];

  function collect(assets: unknown, matches: boolean | undefined, variantIndex?: number) {
    if (matches === false || !Array.isArray(assets)) return;
    for (const [assetIndex, entry] of assets.entries()) {
      const normalized =
        typeof entry === 'string' && !entry.startsWith('/') ? normalizeAssetPath(entry) : undefined;
      const filePath = normalized ? filePaths.get(normalized) : undefined;
      const asset = typeof entry === 'string' ? filePath && bundle.files[filePath] : entry;
      if (asset && typeof asset === 'object') {
        entries.push({
          asset,
          location: filePath ? { filePath, variantIndex } : { variantIndex, assetIndex },
          confirmed: matches === true,
        });
      }
    }
  }

  collect(manifest?.assets, true);
  if (Array.isArray(manifest?.variants)) {
    for (const [index, variant] of manifest.variants.entries()) {
      if (variant) {
        collect(variant.assets, resolution ? matchVariant(variant.when, resolution) : true, index);
      }
    }
  }
  return entries;
}

function readVariantComparison(tokens: string[]) {
  const clause = tokens.join('');
  const stringComparison =
    /^\(*(\$\{env\.(?:language|theme)\})(==|!=)"((?:[^"\\]|\\[\s\S])*)"\)*$/.exec(clause);
  if (stringComparison) {
    const [, metric, operator, text] = stringComparison;
    return { metric, operator, bound: text.replace(/\\([\s\S])/g, '$1') };
  }
  const comparison =
    /^\(*(\$\{env\.(widthPx|heightPx|widthDp|heightDp|density|fontScale)\}(?:[+*/%-]-?(?:\d+(?:\.\d*)?|\.\d+)(?:dp)?)*)\s*(<=|>=|==|!=|<|>)\s*(-?(?:\d+(?:\.\d*)?|\.\d+))(dp)?\)*$/.exec(
      clause,
    );
  if (!comparison) return undefined;
  const [, metric, field, operator, operand, unit] = comparison;
  const bound = Number(operand);
  if (!Number.isFinite(bound) || field.endsWith('Dp') !== (unit === 'dp')) return undefined;
  return {
    metric,
    operator,
    bound,
    minimum: operator.startsWith('<') || operator === '!=' ? -Infinity : bound,
    maximum: operator.startsWith('>') || operator === '!=' ? Infinity : bound,
    excludesMinimum: operator === '>',
    excludesMaximum: operator === '<',
  };
}

function readVariantBounds(when: unknown) {
  const tokens = expressionTokens(when);
  if (!tokens) return [];
  const bounds: NonNullable<ReturnType<typeof readVariantComparison>>[] = [];
  const addClause = (start: number, end: number) => {
    const range = readVariantComparison(tokens.slice(start, end));
    if (range) bounds.push(range);
  };
  let start = 0;
  let depth = 0;
  // A top-level conjunction implies each of its comparisons. A disjunction does not.
  for (const [index, token] of tokens.entries()) {
    if (token === '(') depth++;
    if (token === ')') depth--;
    if (depth === 0 && token === '||') return [];
    if (depth === 0 && token === '&&') {
      addClause(start, index);
      start = index + 1;
    }
  }
  addClause(start, tokens.length);
  return bounds;
}

const MAX_VARIANT_SCOPES = 512;
const MAX_VARIANT_SAMPLES = 16_384;
const MAX_VIEWPORT_PX = 0x7fffffff;

function addPixelSamples(pixels: Set<number>, boundary: number) {
  for (const pixel of [Math.ceil(boundary) - 1, Math.floor(boundary), Math.floor(boundary) + 1]) {
    if (pixel > 0 && pixel <= MAX_VIEWPORT_PX) pixels.add(pixel);
  }
}

function listSampledVariantSets(variants: NonNullable<Manifest['variants']>, indices: number[]) {
  const conditions: Array<{ index: number; tokens: string[] }> = [];
  const axes = new Map<string, Set<number | string>>();
  const unknown: number[] = [];
  const comparison =
    /\$\{env\.(widthPx|heightPx|widthDp|heightDp|density|fontScale|language|theme)\}(<=|>=|==|!=|<|>)([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:dp)?|"(?:[^"\\]|\\[\s\S])*")|([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:dp)?|"(?:[^"\\]|\\[\s\S])*")(<=|>=|==|!=|<|>)\$\{env\.(widthPx|heightPx|widthDp|heightDp|density|fontScale|language|theme)\}/g;
  const referenceEnvironment = getExpressionEnvironment({ width: 480, height: 480, density: 1 });
  for (const index of indices) {
    const tokens = expressionTokens(variants[index].when);
    const bounds: Array<{ field: string; value: string }> = [];
    const remainder = tokens
      ?.join('')
      .replace(
        comparison,
        (clause, directField, directOperator, rhs, lhs, reverseOperator, reverseField) => {
          const field = directField ?? reverseField;
          const operator = directOperator ?? reverseOperator;
          const value: string = rhs ?? lhs;
          const isText = field === 'language' || field === 'theme';
          if (
            isText !== value.startsWith('"') ||
            (isText && operator !== '==' && operator !== '!=') ||
            (!isText && field.endsWith('Dp') !== value.endsWith('dp'))
          ) {
            return clause;
          }
          bounds.push({ field, value });
          return 'true';
        },
      );
    if (
      !tokens ||
      !remainder ||
      !/^(?:true|false|&&|\|\||[()!])+$/.test(remainder) ||
      typeof evaluateExpression(tokens, referenceEnvironment) !== 'boolean'
    ) {
      unknown.push(index);
      continue;
    }
    conditions.push({ index, tokens });
    for (const { field, value } of bounds) {
      const axis = axes.get(field) ?? new Set<number | string>();
      axes.set(field, axis);
      axis.add(
        value.startsWith('"')
          ? value.slice(1, -1).replace(/\\([\s\S])/g, '$1')
          : Number(field.endsWith('Dp') ? value.slice(0, -2) : value),
      );
    }
  }

  const numericBounds = (field: string) => [...(axes.get(field) ?? [])] as number[];
  const floats = new Float32Array(1);
  const bits = new Uint32Array(floats.buffer);
  const addFloatSamples = (samples: Set<number>, boundary: number) => {
    if (!Number.isFinite(boundary) || boundary < 0) return;
    floats[0] = boundary;
    const rounded = bits[0];
    for (const candidate of [rounded - 1, rounded, rounded + 1]) {
      if (candidate > 0 && candidate <= 0x7f7fffff) {
        bits[0] = candidate;
        samples.add(floats[0]);
      }
    }
  };
  const viewports = ['width', 'height'].map((axis) => {
    const pixels = new Set([1]);
    for (const bound of numericBounds(`${axis}Px`)) addPixelSamples(pixels, bound);
    const dpBounds = numericBounds(`${axis}Dp`).filter(
      (bound) => bound > 0 && Number.isFinite(bound),
    );
    // The SDK formats dp to six significant digits. Include the edges of the rounding interval.
    const dpCuts = new Set(
      dpBounds.flatMap((bound) => {
        const halfStep = 0.5 * 10 ** (Math.floor(Math.log10(bound)) - 5);
        return [bound - halfStep, bound, bound + halfStep];
      }),
    );
    return { pixels, dpCuts };
  });
  // Sample normal device scales as well as condition-driven boundaries. Fractional
  // dp cuts in both dimensions can coincide with whole pixels only at higher scales.
  const densities = new Set(viewports.some(({ dpCuts }) => dpCuts.size) ? [1, 0.5, 2, 3, 4] : [1]);
  for (const bound of numericBounds('density')) addFloatSamples(densities, bound);
  for (const { pixels, dpCuts } of viewports) {
    // As density changes, a dp threshold can cross a fixed pixel boundary. Sample both sides.
    for (const pixel of pixels) {
      for (const dp of dpCuts) addFloatSamples(densities, pixel / dp);
    }
  }
  const fontScales = new Set([1]);
  for (const bound of numericBounds('fontScale')) addFloatSamples(fontScales, bound);

  // Each predicate can only change at one of these breakpoints. Sample both sides
  // and the boundary itself to keep the full match set, including later overrides.
  const textAxes = ['language', 'theme'].flatMap((field) => {
    const axis = axes.get(field);
    if (!axis) return [];
    let other = '';
    while (axis.has(other)) other += '_';
    axis.add(other);
    return [{ field, values: axis as Set<string> }];
  });
  const sets = new Map<string, number[]>();
  let samples = 0;
  let truncated = false;
  // Derived dimensions share density. Breakpoint samples can show a real overlap,
  // but they do not prove coverage of every integer pixel size at every density.
  let exhaustive = !axes.has('widthDp') && !axes.has('heightDp');
  const sampleResult = () => ({
    sets: [...sets.values()],
    unknown,
    truncated,
    exhaustive: exhaustive && !truncated,
  });
  const sample = (environment: ReturnType<typeof getExpressionEnvironment>, depth: number) => {
    if (depth < textAxes.length) {
      const { field, values } = textAxes[depth];
      for (const value of values) {
        if (truncated) break;
        environment.set(field, value);
        sample(environment, depth + 1);
      }
      return;
    }
    if (++samples > MAX_VARIANT_SAMPLES) {
      truncated = true;
      return;
    }
    const matches: number[] = [];
    for (const { index, tokens } of conditions) {
      const result = evaluateExpression(tokens, environment);
      if (typeof result !== 'boolean') {
        exhaustive = false;
        return;
      }
      if (result) matches.push(index);
    }
    const key = matches.join(',');
    if (sets.has(key)) return;
    if (sets.size === MAX_VARIANT_SCOPES) truncated = true;
    else sets.set(key, matches);
  };
  for (const density of densities) {
    const effectiveDensity = density < Math.fround(0.000001) ? 1 : density;
    const [widths, heights] = viewports.map(({ pixels, dpCuts }) => {
      const candidates = new Set(pixels);
      for (const dp of dpCuts) addPixelSamples(candidates, dp * effectiveDensity);
      return candidates;
    });
    for (const width of widths) {
      for (const height of heights) {
        const environment = getExpressionEnvironment({ width, height, density });
        for (const fontScale of fontScales) {
          environment.set('fontScale', { value: fontScale, unit: '' });
          sample(environment, 0);
          if (truncated) return sampleResult();
        }
      }
    }
  }
  return sampleResult();
}

export function getManifestAssetLoadability(bundle: JsonUiPackageBundle) {
  const variants = (bundle.files['root.json'] as Manifest | undefined)?.variants;
  const conditions = Array.isArray(variants) ? variants.map((variant) => variant?.when) : [];
  const inactive = conditions.map(
    (when) =>
      typeof when === 'string' &&
      !when.includes('${env.') &&
      matchVariant(when, { width: 480, height: 480, density: 1 }) === false,
  );
  const bounds = conditions.map(readVariantBounds);
  const registrations = listManifestAssets(bundle).filter(
    ({ location }) => location.variantIndex === undefined || !inactive[location.variantIndex],
  );
  const variantsByAsset = new Map<unknown, Set<number | undefined>>();
  for (const { asset, location } of registrations) {
    const indices = variantsByAsset.get(asset) ?? new Set<number | undefined>();
    indices.add(location.variantIndex);
    variantsByAsset.set(asset, indices);
  }
  // Only exclude registrations that cannot overlap. Complex or unresolved predicates
  // may still match together at another resolution.
  const canVariantsLoadTogether = (
    leftIndex: number | undefined,
    rightIndex: number | undefined,
  ) => {
    if (leftIndex === undefined || rightIndex === undefined) return true;
    if (inactive[leftIndex] || inactive[rightIndex]) return false;
    const left = bounds[leftIndex];
    const right = bounds[rightIndex];
    const below = (lower: (typeof left)[number], upper: (typeof right)[number]) =>
      lower.maximum !== undefined &&
      upper.minimum !== undefined &&
      (lower.maximum < upper.minimum ||
        (lower.maximum === upper.minimum && (lower.excludesMaximum || upper.excludesMinimum)));
    const excludesEquality = (a: (typeof left)[number], b: (typeof right)[number]) =>
      a.operator === '==' &&
      ((b.operator === '!=' && a.bound === b.bound) ||
        (b.operator === '==' && a.bound !== b.bound));
    if (
      left.some((a) =>
        right.some(
          (b) =>
            a.metric === b.metric &&
            (below(a, b) || below(b, a) || excludesEquality(a, b) || excludesEquality(b, a)),
        ),
      )
    ) {
      return false;
    }

    // Propagate positive density + pixel bounds into derived dp bounds so provably
    // disjoint px/dp combinations (e.g. widthPx >= 480 && density == 1 vs widthDp < 480dp)
    // remain disjoint even when sampling is non-exhaustive.
    const combined = [...left, ...right];
    const readInterval = (metric: string) => {
      let min = -Infinity;
      let max = Infinity;
      let excludesMin = false;
      let excludesMax = false;
      let hasBound = false;
      for (const b of combined) {
        if (b.metric !== metric || typeof b.bound !== 'number') continue;
        hasBound = true;
        if (b.minimum !== undefined) {
          if (b.minimum > min) {
            min = b.minimum;
            excludesMin = Boolean(b.excludesMinimum);
          } else if (b.minimum === min && b.excludesMinimum) {
            excludesMin = true;
          }
        }
        if (b.maximum !== undefined) {
          if (b.maximum < max) {
            max = b.maximum;
            excludesMax = Boolean(b.excludesMaximum);
          } else if (b.maximum === max && b.excludesMaximum) {
            excludesMax = true;
          }
        }
      }
      return { hasBound, min, max, excludesMin, excludesMax };
    };
    const density = readInterval('${env.density}');
    if (density.hasBound && density.min >= 1e-6 && Number.isFinite(density.max)) {
      const halfStep = (v: number) =>
        v > 0 && Number.isFinite(v) ? 0.5 * 10 ** (Math.floor(Math.log10(v)) - 5) : 0;
      for (const axis of ['width', 'height'] as const) {
        const px = readInterval(`\${env.${axis}Px}`);
        const dp = readInterval(`\${env.${axis}Dp}`);
        if (!px.hasBound || !dp.hasBound) continue;
        if (px.min > 0 && Number.isFinite(dp.max)) {
          const exact =
            Number.isInteger(px.min) && Number.isInteger(density.max) && px.min % density.max === 0;
          const rawImpliedMin = px.min / density.max;
          const impliedMin = exact ? rawImpliedMin : rawImpliedMin - halfStep(rawImpliedMin);
          const strict = exact && (px.excludesMin || density.excludesMax || dp.excludesMax);
          if (dp.max < impliedMin || (dp.max === impliedMin && strict)) {
            return false;
          }
        }
        if (Number.isFinite(px.max) && px.max > 0 && dp.min > -Infinity) {
          const exact =
            Number.isInteger(px.max) && Number.isInteger(density.min) && px.max % density.min === 0;
          const rawImpliedMax = px.max / density.min;
          const impliedMax = exact ? rawImpliedMax : rawImpliedMax + halfStep(rawImpliedMax);
          const strict = exact && (px.excludesMax || density.excludesMin || dp.excludesMin);
          if (dp.min > impliedMax || (dp.min === impliedMax && strict)) {
            return false;
          }
        }
      }
    }
    return true;
  };
  const canLoadTogether = (first: unknown, second: unknown) => {
    const left = variantsByAsset.get(first);
    const right = variantsByAsset.get(second);
    if (!left || !right) return false;
    for (const a of left) {
      for (const b of right) {
        if (canVariantsLoadTogether(a, b)) return true;
      }
    }
    return false;
  };
  return { registrations, canLoadTogether, canVariantsLoadTogether };
}

export function listCoLoadableManifestAssets(bundle: JsonUiPackageBundle, owner: unknown) {
  const { registrations, canLoadTogether } = getManifestAssetLoadability(bundle);
  const registered = registrations.some(({ asset }) => asset === owner);
  return registrations
    .filter(({ asset }) => !registered || canLoadTogether(owner, asset))
    .map(({ asset }) => asset);
}

function buildManifestScopeContext(bundle: JsonUiPackageBundle) {
  const manifest = bundle.files['root.json'] as Manifest | undefined;
  const variants = Array.isArray(manifest?.variants) ? manifest.variants : [];
  const registrations = listManifestAssets(bundle);
  const staticMatches = variants.map((variant) => {
    if (!variant || (typeof variant.when === 'string' && variant.when.includes('${env.')))
      return undefined;
    return matchVariant(variant.when, { width: 480, height: 480, density: 1 });
  });
  const makeScope = (label: string, variantIndices: number[] = []) => {
    const included = new Set(variantIndices);
    for (const [index, matched] of staticMatches.entries()) {
      if (matched === true) included.add(index);
    }
    const entries = registrations.filter(
      ({ location: { variantIndex: index } }) => index === undefined || included.has(index),
    );
    const assets = entries.map(({ asset }) => asset);
    return {
      label,
      entries,
      assets,
      constants: resolveStudioConstants(assets),
      variantIndices: [...included],
    };
  };
  const variantLabel = (index: number) => `variant ${variants[index].id || index + 1}`;
  return { variants, registrations, staticMatches, makeScope, variantLabel };
}

export function listManifestScopes(bundle: JsonUiPackageBundle) {
  const { variants, staticMatches, makeScope, variantLabel } = buildManifestScopeContext(bundle);
  const conditional = variants.flatMap((variant, index) =>
    variant && staticMatches[index] === undefined ? [index] : [],
  );
  const sampled = listSampledVariantSets(variants, conditional);
  const unknown = new Set(sampled.unknown);
  const reachable = sampled.sets.map((set) => new Set(set));
  // An edit to a variant asset may rely on every registration implied by its condition.
  // An incomplete search can only prove identical environment predicates.
  const scopes = conditional.flatMap((index) => {
    const when = variants[index].when;
    const matches =
      !sampled.truncated && !unknown.has(index)
        ? reachable.filter((set) => set.has(index))
        : undefined;
    if (matches?.length === 0) return [];
    const implied = conditional.filter(
      (other) =>
        other === index ||
        (typeof when === 'string' &&
          !when.includes('${constant.') &&
          when === variants[other].when) ||
        matches?.every((set) => set.has(other)),
    );
    return [makeScope(variantLabel(index), implied)];
  });
  return [makeScope('base assets'), ...scopes];
}

export function listManifestValidationScopes(bundle: JsonUiPackageBundle) {
  const { variants, registrations, staticMatches, makeScope, variantLabel } =
    buildManifestScopeContext(bundle);
  const relevantTypes = new Set([
    'constant',
    'imageSet',
    'styleSet',
    'interactionTemplate',
    'viewTemplate',
    'viewScreen',
    'screenFlow',
  ]);
  const conditional = [
    ...new Set(
      registrations.flatMap(({ asset, location: { variantIndex } }) =>
        variantIndex !== undefined &&
        staticMatches[variantIndex] === undefined &&
        relevantTypes.has((asset as { type: string }).type)
          ? [variantIndex]
          : [],
      ),
    ),
  ];
  const sampled = listSampledVariantSets(variants, conditional);
  const scopeForSet = (indices: number[]) =>
    makeScope(indices.map(variantLabel).join(' + ') || 'base assets', indices);
  if (sampled.unknown.length === 0) {
    return {
      scopes: sampled.sets.map(scopeForSet),
      truncated: sampled.truncated,
      exact: sampled.exhaustive,
      sampledOnly: true,
    };
  }

  const { canVariantsLoadTogether } = getManifestAssetLoadability(bundle);
  const grouped = new Map<unknown, number[]>();
  for (const index of sampled.unknown) {
    const when = variants[index].when;
    // A predicate that reads a constant can change after earlier variants load.
    const key = typeof when === 'string' && !when.includes('${constant.') ? when : index;
    const group = grouped.get(key) ?? [];
    group.push(index);
    grouped.set(key, group);
  }
  const possible = [...grouped.values()];
  const sets: number[][] = [];
  let comparisons = 0;
  let truncated = sampled.truncated;
  // Keep smaller subsets too. Adding a later variant can mask a conflict by overriding a key.
  const visit = (included: number[], candidates: number[][]) => {
    if (sets.length === MAX_VARIANT_SCOPES) {
      truncated = true;
      return;
    }
    sets.push([...included].sort((a, b) => a - b));
    for (const [index, group] of candidates.entries()) {
      if (comparisons > MAX_VARIANT_SAMPLES || sets.length === MAX_VARIANT_SCOPES) {
        truncated = true;
        return;
      }
      if (
        included.every((left) => {
          comparisons++;
          return canVariantsLoadTogether(left, group[0]);
        })
      ) {
        visit([...included, ...group], candidates.slice(index + 1));
      }
    }
  };
  for (const indices of sampled.sets) {
    if (sets.length === MAX_VARIANT_SCOPES || comparisons > MAX_VARIANT_SAMPLES) {
      truncated = true;
      break;
    }
    visit(indices, possible);
  }
  return { scopes: sets.map(scopeForSet), truncated, exact: false, sampledOnly: false };
}

export function resolveManifestAssetIds(
  scopes: ReturnType<typeof listManifestScopes>,
  asset: { id: string },
): { ids: Set<string>; unresolved: boolean } {
  if (!asset.id.includes('${')) return { ids: new Set([asset.id]), unresolved: false };

  const registrations = scopes.filter(({ assets }) => assets.includes(asset));
  const ids = new Set<string>();
  let unresolved = registrations.length === 0;
  for (const { constants } of registrations) {
    const id = resolveStudioString(asset.id, constants);
    if (id) ids.add(id);
    else unresolved = true;
  }
  return { ids, unresolved };
}

export function listAssetLoadScopes(bundle: JsonUiPackageBundle, asset?: unknown) {
  const validation = listManifestValidationScopes(bundle);
  const scopes = validation.truncated ? listManifestScopes(bundle) : validation.scopes;
  const registered = scopes.filter(({ assets }) => assets.includes(asset));
  // New and adopted assets load from the base manifest.
  return registered.length ? registered : scopes;
}

export function listScopedTemplateDefinitions(
  {
    entries,
    constants,
  }: {
    entries: ReturnType<typeof listManifestAssets>;
    constants: Record<string, unknown> | undefined;
  },
  templateRef: string,
  resolution?: CanvasResolution,
): ResolvedStudioAsset<JsonUiTemplateAsset>[] {
  const templateId = resolveStudioString(templateRef, constants, resolution);
  if (!templateId) return [];
  return entries.flatMap(({ asset, location }) => {
    const template = asset as Partial<JsonUiTemplateAsset>;
    return template.type === 'viewTemplate' &&
      typeof template.id === 'string' &&
      resolveStudioString(template.id, constants, resolution) === templateId &&
      template.node
      ? [{ asset: template as JsonUiTemplateAsset, location }]
      : [];
  });
}

export function hasUnresolvedBindingAssets(
  entries: ReturnType<typeof listManifestAssets>,
): boolean {
  return entries.some(({ asset, confirmed }) => {
    const candidate = asset as Partial<StudioAsset>;
    return (
      (candidate.type === 'viewScreen' || candidate.type === 'viewTemplate') &&
      (!confirmed || (typeof candidate.id === 'string' && candidate.id.includes('${')))
    );
  });
}

function collectStudioAssetCandidates<Type extends StudioAsset['type']>(
  bundle: JsonUiPackageBundle,
  type: Type,
  resolution?: CanvasResolution,
) {
  type Asset = Extract<StudioAsset, { type: Type }>;
  type Candidate = ResolvedStudioAsset<Asset> & { confirmed: boolean };
  const byId = new Map<string, Map<string, Candidate>>();
  const registrations = listManifestAssets(bundle, resolution).filter(
    ({ location }) => resolution || location.variantIndex === undefined,
  );
  let constants: ReturnType<typeof getStudioConstants> | null = null;
  for (const { asset, location, confirmed } of registrations as Candidate[]) {
    if (asset.type !== type || typeof asset.id !== 'string') continue;
    const authoredId = asset.id;
    if (authoredId.includes('${') && constants === null) {
      constants = constantsForRegistrations(registrations, resolution);
    }
    const resolvedId = resolveStudioString(authoredId, constants ?? undefined, resolution);
    const id = resolvedId ?? authoredId;
    let candidates = byId.get(id);
    if (!candidates) {
      candidates = new Map();
      byId.set(id, candidates);
    }
    const key =
      'filePath' in location
        ? `file:${location.filePath}`
        : `inline:${location.variantIndex ?? 'base'}:${location.assetIndex}`;
    const prior = candidates.get(key);
    if (!prior || (!prior.confirmed && confirmed)) {
      candidates.set(key, {
        asset: id === authoredId ? asset : { ...asset, id },
        location: id === authoredId ? location : { ...location, authoredId },
        confirmed: confirmed && resolvedId !== undefined,
      });
    }
  }
  return byId;
}

function selectStudioAssetCandidate<Asset>(
  candidates: ReadonlyMap<string, ResolvedStudioAsset<Asset> & { confirmed: boolean }>,
  loadedByWasm: boolean,
): ResolvedStudioAsset<Asset> | undefined {
  const candidate = candidates.values().next().value;
  if (candidates.size === 1 && (candidate?.confirmed || loadedByWasm)) return candidate;
  if (loadedByWasm) {
    // A successful WASM load rules out a second active definition with the same ID.
    const confirmed = [...candidates.values()].filter((entry) => entry.confirmed);
    if (confirmed.length === 1) return confirmed[0];
  }
  return undefined;
}

export function resolveStudioAsset<Type extends StudioAsset['type']>(
  bundle: JsonUiPackageBundle,
  type: Type,
  id: string,
  resolution?: CanvasResolution,
  options: AssetResolutionOptions = {},
): ResolvedStudioAsset<Extract<StudioAsset, { type: Type }>> | undefined {
  if (options.loadedAssetIds && !options.loadedAssetIds.includes(id)) return undefined;
  const candidates = collectStudioAssetCandidates(bundle, type, resolution).get(id);
  if (!candidates) return undefined;
  const candidate = selectStudioAssetCandidate(candidates, options.loadedAssetIds !== undefined);
  if (!candidate) {
    if (options.omitAmbiguous) return undefined;
    throw new Error(
      `Cannot resolve ${type} '${id}' unambiguously from root.json at this canvas resolution.`,
    );
  }
  return candidate && { asset: candidate.asset, location: candidate.location };
}

export function listResolvedStudioAssets<Type extends StudioAsset['type']>(
  bundle: JsonUiPackageBundle,
  type: Type,
  resolution?: CanvasResolution,
  { omitAmbiguous = true, loadedAssetIds }: AssetResolutionOptions = {},
): Array<ResolvedStudioAsset<Extract<StudioAsset, { type: Type }>>> {
  const byId = collectStudioAssetCandidates(bundle, type, resolution);
  const resolved: Array<ResolvedStudioAsset<Extract<StudioAsset, { type: Type }>>> = [];
  const loaded = loadedAssetIds && new Set(loadedAssetIds);
  for (const [id, candidates] of byId) {
    if (loaded && !loaded.has(id)) continue;
    const candidate = selectStudioAssetCandidate(candidates, loaded !== undefined);
    if (!candidate) {
      if (omitAmbiguous) continue;
      throw new Error(
        `Cannot resolve ${type} '${id}' unambiguously from root.json at this canvas resolution.`,
      );
    }
    resolved.push({ asset: candidate.asset, location: candidate.location });
  }
  return resolved;
}

export function chooseStudioScreenId(
  bundle: JsonUiPackageBundle,
  resolution: CanvasResolution,
  preferred: string,
): string | undefined {
  // Retain a previously mounted screen if its registration still may match. The
  // runtime validates the mount when a condition cannot be evaluated statically.
  const hasPreferred =
    !preferred.includes('${') &&
    collectStudioAssetCandidates(bundle, 'viewScreen', resolution).has(preferred);
  return hasPreferred
    ? preferred
    : listResolvedStudioAssets(bundle, 'viewScreen', resolution)[0]?.asset.id;
}

export function getConstantReferencePath(value: string): string | undefined {
  return /^\$\{constant\.([^{}]+)\}$/.exec(value)?.[1];
}

function isConstantObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function resolveStudioConstant(
  value: unknown,
  constants: Record<string, unknown> | undefined,
): unknown {
  const path = typeof value === 'string' && getConstantReferencePath(value);
  if (!path || !constants) return value;
  return path
    .split('.')
    .reduce<unknown>(
      (current, key) =>
        isConstantObject(current) && Object.hasOwn(current, key) ? current[key] : undefined,
      constants,
    );
}

function evaluateStudioExpression(
  tokens: readonly string[],
  constants: Record<string, unknown> | undefined,
  environment: ReturnType<typeof getExpressionEnvironment> | undefined,
): string | number | boolean | undefined {
  const result = evaluateExpression(tokens, environment, constants);
  if (typeof result !== 'object') return result;
  const { value, unit } = result;
  if (!Number.isFinite(value)) return undefined;
  if (unit === '') {
    const rounded = Math.round(value);
    return Math.abs(value - rounded) < 0.000001 ? rounded : value;
  }
  const rounded = Math.abs(value) < 0.000001 ? 0 : Number(value.toPrecision(6));
  const absolute = Math.abs(rounded);
  const numberText =
    rounded !== 0 && (absolute < 0.0001 || absolute >= 1_000_000)
      ? rounded.toExponential().replace(/e([+-])(\d)$/, 'e$10$2')
      : String(rounded);
  return `${numberText}dp`;
}

function expandConstantValue(
  value: unknown,
  constants: Record<string, unknown>,
  environment: ReturnType<typeof getExpressionEnvironment> | undefined,
): unknown {
  if (typeof value === 'string' && value.startsWith('${') && value.endsWith('}')) {
    const tokens = expressionTokens(value);
    if (tokens) return evaluateStudioExpression(tokens, constants, environment);
    const resolved = resolveStudioConstant(value, constants);
    return resolved === value ? undefined : resolved;
  }
  if (Array.isArray(value)) {
    return value.map((item) => expandConstantValue(item, constants, environment));
  }
  if (isConstantObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        expandConstantValue(item, constants, environment),
      ]),
    );
  }
  return value;
}

function mergeConstantData(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...previous,
    ...Object.fromEntries(
      Object.entries(next).map(([key, value]) => {
        const prior = Object.hasOwn(previous, key) ? previous[key] : undefined;
        return [
          key,
          isConstantObject(prior) && isConstantObject(value)
            ? mergeConstantData(prior, value)
            : value,
        ];
      }),
    ),
  };
}

export function resolveStudioConstants(
  assets: Iterable<unknown>,
  resolution?: CanvasResolution,
): Record<string, unknown> {
  let constants: Record<string, unknown> = {};
  const environment = resolution && getExpressionEnvironment(resolution);
  for (const asset of new Set(assets)) {
    if (!isConstantObject(asset) || asset.type !== 'constant') continue;
    const data = expandConstantValue(asset.data, constants, environment);
    if (isConstantObject(data)) {
      // The runtime resolves each constant asset against earlier assets before merging it.
      constants = mergeConstantData(constants, data);
    }
  }
  return constants;
}

function constantsForRegistrations(
  registrations: ReturnType<typeof listManifestAssets>,
  resolution?: CanvasResolution,
) {
  if (
    registrations.some(
      ({ asset, confirmed }) => !confirmed && (asset as { type?: unknown }).type === 'constant',
    )
  ) {
    return undefined;
  }
  return resolveStudioConstants(
    registrations.map(({ asset }) => asset),
    resolution,
  );
}

export function getStudioConstants(bundle: JsonUiPackageBundle, resolution: CanvasResolution) {
  return constantsForRegistrations(listManifestAssets(bundle, resolution), resolution);
}

function stylesForRegistrations(
  registrations: ReturnType<typeof listManifestAssets>,
  constants: ReturnType<typeof getStudioConstants>,
) {
  const styles = new Map<string, Record<string, unknown>>();
  for (const { asset, confirmed } of registrations) {
    if (!isConstantObject(asset) || asset.type !== 'styleSet') continue;
    const entries = resolveStudioConstant(asset.styles, constants);
    if (!isConstantObject(entries)) continue;
    for (const [name, value] of Object.entries(entries)) {
      const style = resolveStudioConstant(value, constants);
      if (confirmed && isConstantObject(style)) styles.set(name, style);
      // An unresolved variant can replace a previously loaded style of the same name.
      else styles.delete(name);
    }
  }
  return styles;
}

export function getStudioStyleNames(bundle: JsonUiPackageBundle, resolution: CanvasResolution) {
  const registrations = listManifestAssets(bundle, resolution);
  return [
    ...stylesForRegistrations(
      registrations,
      constantsForRegistrations(registrations, resolution),
    ).keys(),
  ];
}

export function getStudioReferencedStyles(
  bundle: JsonUiPackageBundle,
  resolution: CanvasResolution,
  refs: readonly string[],
): Record<string, unknown>[] {
  const registrations = listManifestAssets(bundle, resolution);
  const constants = constantsForRegistrations(registrations, resolution);
  const styles = stylesForRegistrations(registrations, constants);
  return refs.flatMap((ref) => {
    const name = resolveStudioString(ref, constants, resolution);
    const entry = name ? styles.get(name) : undefined;
    return entry ? [entry] : [];
  });
}

export function listStudioImages(
  bundle: JsonUiPackageBundle,
  resolution: CanvasResolution,
): JsonUiImageEntry[] {
  const registrations = listManifestAssets(bundle, resolution);
  const constants = constantsForRegistrations(registrations, resolution);
  const images = new Map<string, JsonUiImageEntry>();
  for (const { asset, confirmed, location } of registrations) {
    if (!confirmed || !isConstantObject(asset) || asset.type !== 'imageSet') continue;
    const entries = resolveStudioConstant(asset.images, constants);
    if (!Array.isArray(entries)) continue;
    const directory =
      'filePath' in location
        ? location.filePath.slice(0, location.filePath.lastIndexOf('/') + 1)
        : '';
    for (const entry of entries as unknown[]) {
      const image = resolveStudioConstant(entry, constants);
      if (!isConstantObject(image)) continue;
      const id = resolveStudioConstant(image.id, constants);
      const src = resolveStudioConstant(image.src, constants);
      if (
        typeof id !== 'string' ||
        typeof src !== 'string' ||
        id.includes('${') ||
        src.includes('${')
      ) {
        continue;
      }
      const width = resolveStudioConstant(image.width, constants);
      const height = resolveStudioConstant(image.height, constants);
      images.set(id, {
        id,
        src: src.startsWith('/') ? src : (normalizeAssetPath(directory + src) ?? src),
        width: typeof width === 'number' ? width : undefined,
        height: typeof height === 'number' ? height : undefined,
      });
    }
  }
  return [...images.values()];
}

export function resolveStudioString(
  value: string,
  constants: Record<string, unknown> | undefined,
  resolution?: CanvasResolution,
): string | undefined {
  const resolved = resolveStudioValue(value, constants, resolution);
  return typeof resolved === 'string' && !resolved.includes('${') ? resolved : undefined;
}

export function resolveStudioValue(
  value: unknown,
  constants: Record<string, unknown> | undefined,
  resolution?: CanvasResolution,
): unknown {
  const expanded = resolveStudioConstant(value, constants);
  const tokens = expressionTokens(expanded);
  return tokens
    ? evaluateStudioExpression(
        tokens,
        constants,
        resolution && getExpressionEnvironment(resolution),
      )
    : expanded;
}

export function getStudioBindingOptionCount(
  bundle: JsonUiPackageBundle,
  resolution: CanvasResolution,
  options: unknown,
): number | undefined {
  const resolved =
    typeof options === 'string' && getConstantReferencePath(options)
      ? resolveStudioConstant(options, getStudioConstants(bundle, resolution))
      : options;
  if (Array.isArray(resolved) && resolved.every((option) => typeof option === 'string')) {
    return resolved.length || undefined;
  }
  if (typeof resolved === 'string' && resolved.trim() && !resolved.includes('${')) {
    return resolved.split('\n').length;
  }
  return undefined;
}

export function getStudioAssetAtLocation(bundle: JsonUiPackageBundle, location: AssetLocation) {
  if ('filePath' in location) return bundle.files[location.filePath];
  const manifest = bundle.files['root.json'] as Manifest | undefined;
  const scope =
    location.variantIndex === undefined ? manifest : manifest?.variants?.[location.variantIndex];
  return scope?.assets?.[location.assetIndex];
}

export function replaceResolvedStudioAsset(
  bundle: JsonUiPackageBundle,
  { asset, location }: ResolvedStudioAsset,
  replacement: unknown,
): JsonUiPackageBundle {
  const authoredId = location.authoredId ?? asset.id;
  if (location.authoredId && isConstantObject(replacement) && replacement.id === asset.id) {
    replacement = { ...replacement, id: authoredId };
  }
  const files = { ...bundle.files };
  if ('filePath' in location) {
    if (replacement === undefined) delete files[location.filePath];
    else files[location.filePath] = replacement;
  } else {
    const manifest = structuredClone(files['root.json']) as Manifest;
    const assets =
      location.variantIndex === undefined
        ? manifest.assets!
        : manifest.variants![location.variantIndex].assets!;
    const matchesAsset = (entry: unknown) => {
      const candidate = entry as StudioAsset | undefined;
      return candidate?.type === asset.type && candidate.id === authoredId;
    };
    const index = matchesAsset(assets[location.assetIndex])
      ? location.assetIndex
      : assets.findIndex(matchesAsset);
    if (index < 0)
      throw new Error(`Inline ${asset.type} '${asset.id}' no longer exists in root.json.`);
    if (replacement === undefined) assets.splice(index, 1);
    else assets[index] = replacement;
    files['root.json'] = manifest;
  }
  return { ...bundle, files };
}

export function rewriteManifestFileRegistrations(
  files: JsonUiPackageBundle['files'],
  filePath: string,
  newFilePath?: string,
): void {
  const normalize = (path: string) => normalizeAssetPath(path.replace(/\\/g, '/'));
  const normalized = normalize(filePath);
  const manifest = structuredClone(files['root.json']) as Manifest | undefined;
  if (!normalized || !manifest || typeof manifest !== 'object') return;
  for (const scope of [manifest, ...(Array.isArray(manifest.variants) ? manifest.variants : [])]) {
    if (Array.isArray(scope?.assets)) {
      scope.assets = scope.assets.flatMap((asset) =>
        typeof asset !== 'string' || normalize(asset) !== normalized
          ? [asset]
          : newFilePath === undefined
            ? []
            : [newFilePath],
      );
    }
  }
  files['root.json'] = manifest;
}
