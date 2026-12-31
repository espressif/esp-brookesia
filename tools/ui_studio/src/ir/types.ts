/**
 * Brookesia JSON UI IR (v0.1.1 canonical + Studio lossless round-trip model)
 *
 * Every runtime node in this file maps 1:1 to esp_brookesia::gui::Document / Node
 * for downstream native C/C++ code generation. Editor-only state (viewport, locks,
 * guides, layer notes) lives strictly in StudioSidecarMeta (`studio.meta.json`).
 */

export type JsonUiScalar = number | string;

export type JsonUiNodeType =
  | 'viewScreen'
  | 'container'
  | 'label'
  | 'button'
  | 'image'
  | 'frameView'
  | 'textInput'
  | 'slider'
  | 'switch'
  | 'checkbox'
  | 'dropdown'
  | 'progressBar'
  | 'spinner'
  | 'arc'
  | 'line'
  | 'table'
  | 'keyboard'
  | 'canvas'
  | 'templateRef'
  | 'slot';

export interface JsonUiLayout {
  type?: 'none' | 'flex' | 'grid';
  flexFlow?: 'row' | 'column' | 'rowWrap' | 'columnWrap';
  mainAlign?:
    | 'start'
    | 'center'
    | 'end'
    | 'spaceBetween'
    | 'spaceAround'
    | 'spaceEvenly'
    | 'stretch';
  crossAlign?:
    | 'start'
    | 'center'
    | 'end'
    | 'spaceBetween'
    | 'spaceAround'
    | 'spaceEvenly'
    | 'stretch';
  gap?: JsonUiScalar;
  gridTemplateColumns?: JsonUiScalar[];
  gridTemplateRows?: JsonUiScalar[];
  [extra: string]: unknown;
}

export interface JsonUiPlacement {
  mode?: 'flow' | 'absolute' | 'relative';
  width?: JsonUiScalar;
  height?: JsonUiScalar;
  aspectRatio?: number;
  x?: JsonUiScalar;
  y?: JsonUiScalar;
  align?: string;
  relativeTo?: string;
  gridColumn?: number;
  gridRow?: number;
  gridColumnSpan?: number;
  gridRowSpan?: number;
  alignSelf?: 'start' | 'center' | 'end' | 'stretch';
  flexGrow?: number;
  [extra: string]: unknown;
}

export interface JsonUiStyle {
  bgColor?: string;
  bgGradientColor?: string;
  bgGradientDirection?: 'none' | 'horizontal' | 'vertical';
  bgMainStop?: number;
  bgGradientStop?: number;
  bgGradientOpacity?: number;
  textColor?: string;
  textAlign?: 'auto' | 'left' | 'center' | 'right';
  borderColor?: string;
  borderWidth?: JsonUiScalar;
  radius?: JsonUiScalar;
  padding?: JsonUiScalar;
  paddingTop?: JsonUiScalar;
  paddingRight?: JsonUiScalar;
  paddingBottom?: JsonUiScalar;
  paddingLeft?: JsonUiScalar;
  margin?: JsonUiScalar;
  marginTop?: JsonUiScalar;
  marginRight?: JsonUiScalar;
  marginBottom?: JsonUiScalar;
  marginLeft?: JsonUiScalar;
  shadowWidth?: JsonUiScalar;
  shadowOffsetX?: JsonUiScalar;
  shadowOffsetY?: JsonUiScalar;
  shadowColor?: string;
  opacity?: number;
  font?: string;
  fontSize?: JsonUiScalar;
  imageOpacity?: number;
  imageRecolor?: string;
  imageRecolorOpacity?: number;
  arcColor?: string;
  arcGradientColor?: string;
  arcWidth?: JsonUiScalar;
  arcOpacity?: number;
  arcRounded?: boolean;
  arcGradientSegments?: number;
  lineColor?: string;
  lineWidth?: JsonUiScalar;
  clipCorner?: boolean;
  [extra: string]: unknown;
}

export interface JsonUiPartStyleSet {
  style?: JsonUiStyle;
  stateStyles?: Record<string, JsonUiStyle>;
  [shorthandField: string]: unknown;
}

export interface JsonUiCanvasCommand {
  type: 'fill' | 'pixel';
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  color: string;
}

export interface JsonUiTableCell {
  row: number;
  column: number;
  text: string;
}

export type StudioVisualStyle = {
  bgColor?: string;
  bgGradientColor?: string;
  bgGradientOpacity?: number;
  bgOpa?: number;
  borderOpa?: number;
  borderWidth?: number;
  opacity?: number;
};

export interface StudioVisualDocument {
  screenIds: string[];
  fontIds?: string[];
  constants?: Record<string, unknown>;
  images?: JsonUiImageEntry[];
  styles: Record<string, StudioVisualStyle & { hasProperties: boolean }>;
  nodes: Array<{
    screenId: string;
    path: string;
    id: string;
    type: string;
    styleRefs: string[];
    style: StudioVisualStyle;
    bindings?: Record<string, string>;
  }>;
}

export type JsonUiEventType =
  | 'pressed'
  | 'pressing'
  | 'pressLost'
  | 'released'
  | 'clicked'
  | 'longPressed'
  | 'longPressedRepeat'
  | 'focused'
  | 'defocused'
  | 'valueChanged'
  | 'ready'
  | 'cancel'
  | 'scroll'
  | 'gesture';

export type JsonUiEventEffectType =
  | 'emitAction'
  | 'setProperty'
  | 'setProperties'
  | 'startAnimation'
  | 'stopAnimation';

export interface JsonUiEventPropertyUpdate {
  target?: string;
  field: string;
  value: string | number | boolean;
}

export interface JsonUiEventEffect {
  type: JsonUiEventEffectType;
  target?: string;
  action?: string;
  requireValidPress?: boolean;
  field?: string;
  value?: string | number | boolean;
  updates?: JsonUiEventPropertyUpdate[];
  animationId?: string;
  animation?: JsonUiAnimation;
  [extra: string]: unknown;
}

export interface JsonUiEventBinding {
  type: JsonUiEventType;
  action?: string;
  effects?: JsonUiEventEffect[];
  [extra: string]: unknown;
}

export type JsonUiAnimationTrigger = 'manual' | 'mount' | 'show' | 'hide';

export type JsonUiAnimationProperty =
  | 'opacity'
  | 'x'
  | 'y'
  | 'width'
  | 'height'
  | 'scale'
  | 'angle'
  | 'offsetX'
  | 'offsetY';

export type JsonUiAnimationEasing =
  | 'linear'
  | 'easeIn'
  | 'easeOut'
  | 'easeInOut'
  | 'overshoot'
  | 'bounce'
  | 'step';

export interface JsonUiAnimation {
  id?: string;
  trigger?: JsonUiAnimationTrigger;
  property?: JsonUiAnimationProperty;
  fromMode?: 'absolute' | 'current';
  from?: number;
  toMode?: 'absolute' | 'relative';
  to?: number;
  duration?: number;
  delay?: number;
  easing?: JsonUiAnimationEasing;
  repeat?: number;
  playback?: boolean;
  [extra: string]: unknown;
}

export interface JsonUiScreenFlowTransition {
  from?: string[];
  action: string;
  to: string;
}

export interface JsonUiScreenFlow {
  type: 'screenFlow';
  id: string;
  screens: string[];
  initial: string;
  transitions?: JsonUiScreenFlowTransition[];
}

export interface JsonUiNode {
  type: JsonUiNodeType;
  id?: string;
  templateId?: string;
  mountMode?: 'eager' | 'dynamic';
  commonProps?: {
    disabled?: boolean;
    clickable?: boolean;
    scrollable?: boolean;
    pressLock?: boolean;
    hidden?: boolean;
    angle?: number;
    zoom?: number;
    clickArea?: { left?: number; right?: number; top?: number; bottom?: number } | number;
    [extra: string]: unknown;
  };
  labelProps?: { text: string; [extra: string]: unknown };
  buttonProps?: Record<string, unknown>;
  imageProps?: {
    src: string;
    innerAlign?: string;
    recolor?: string;
    recolorOpacity?: number;
    [extra: string]: unknown;
  };
  rangeProps?: {
    value?: number;
    min?: number;
    max?: number;
    step?: number;
    draggable?: boolean;
    [extra: string]: unknown;
  };
  toggleProps?: { checked?: boolean; [extra: string]: unknown };
  textInputProps?: {
    text?: string;
    placeholder?: string;
    password?: boolean;
    multiline?: boolean;
    maxLength?: number;
    [extra: string]: unknown;
  };
  dropdownProps?: { options?: string[] | string; selectedIndex?: number; [extra: string]: unknown };
  lineProps?: { points?: Array<{ x: number; y: number }>; [extra: string]: unknown };
  tableProps?: {
    rows?: number;
    columns?: number;
    cells?: JsonUiTableCell[];
    [extra: string]: unknown;
  };
  keyboardProps?: {
    mode?: 'text' | 'upper' | 'number' | 'special';
    popovers?: boolean;
    targetTextInput?: string;
    [extra: string]: unknown;
  };
  canvasProps?: {
    commands?: JsonUiCanvasCommand[];
    [extra: string]: unknown;
  };
  frameViewProps?: {
    autoRegisterOutput?: boolean;
    outputName?: string;
    colorFormat?: 'RGB565' | 'RGB888';
    [extra: string]: unknown;
  };
  layout?: JsonUiLayout;
  placement?: JsonUiPlacement;
  style?: JsonUiStyle;
  stateStyles?: Record<string, JsonUiStyle>;
  partStyles?: Record<string, JsonUiPartStyleSet>;
  styleRefs?: string[];
  interactionRefs?: string[];
  bindings?: Record<string, string>;
  events?: JsonUiEventBinding[];
  animations?: JsonUiAnimation[];
  slots?: Record<string, JsonUiNode[]>;
  overrides?: Record<string, Record<string, unknown>>;
  children?: JsonUiNode[];
  [extra: string]: unknown;
}

export interface JsonUiScreenAsset {
  type: 'viewScreen';
  id: string;
  mountMode?: 'eager' | 'dynamic';
  node?: JsonUiNode;
  layout?: JsonUiLayout;
  placement?: JsonUiPlacement;
  style?: JsonUiStyle;
  children?: JsonUiNode[];
  [extra: string]: unknown;
}

export interface JsonUiTemplateAsset {
  type: 'viewTemplate';
  id: string;
  node: JsonUiNode;
  [extra: string]: unknown;
}

export interface JsonUiImageEntry {
  id: string;
  src: string;
  width?: number;
  height?: number;
  preload?: boolean;
}

export interface JsonUiImageSetAsset {
  type: 'imageSet';
  images: JsonUiImageEntry[];
}

export interface JsonUiPackageBundle {
  /** Path -> parsed JSON file map (e.g. "root.json", "screens/home.json", "constants/default.json") */
  files: Record<string, unknown>;
  /** Optional relative asset path -> binary bytes or base64 data URL (e.g. "images/logo.png") */
  binaryAssets?: Record<string, string | Uint8Array>;
}

export interface StudioNodeEditorMeta {
  displayName?: string;
  locked?: boolean;
  collapsed?: boolean;
  notes?: string;
}

export const EXPORT_TARGET_BOARD_IDS = [
  'esp32_p4x_function_ev',
  'esp32_s31_korvo1',
  'esp32_s3_korvo2_v3',
] as const;

export type ExportTargetBoardId = (typeof EXPORT_TARGET_BOARD_IDS)[number];

export const DEFAULT_EXPORT_TARGET_BOARD: ExportTargetBoardId = 'esp32_p4x_function_ev';

export interface StudioSidecarMeta {
  schemaVersion: '0.1.0';
  projectName?: string;
  canvasResolution: { width: number; height: number; density: number };
  screenShape?: 'rect' | 'circle';
  targetBoard?: ExportTargetBoardId;
  viewport: { panX: number; panY: number; zoom: number };
  guides: Array<{ axis: 'x' | 'y'; offset: number }>;
  nodes: Record<string, StudioNodeEditorMeta>;
  /** Studio preview display formatting (prefix/suffix like "%" or "°C") keyed by nodePath */
  bindingFormats?: Record<string, { prefix?: string; suffix?: string }>;
}

export interface WasmResolvedFrame {
  path: string;
  parentPath: string;
  id: string;
  type: string;
  localX: number;
  localY: number;
  x: number;
  y: number;
  width: number;
  height: number;
  contentX: number;
  contentY: number;
  contentWidth: number;
  contentHeight: number;
  layoutType: 'none' | 'flex' | 'grid';
  flexFlow: 'row' | 'column' | 'rowWrap' | 'columnWrap';
  placementMode: 'flow' | 'absolute' | 'relative';
  hidden?: boolean;
  scrollable?: boolean;
}
