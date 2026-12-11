import { tr } from '../i18n/index.ts';
import type { JsonUiNode, JsonUiNodeType } from './types.ts';

export type WidgetPaletteCategory = 'layout' | 'basic' | 'input' | 'data';

export type WidgetPresetId =
  | 'container'
  | 'flex_row'
  | 'flex_column'
  | 'label'
  | 'button'
  | 'image'
  | 'line'
  | 'arc'
  | 'slider'
  | 'switch'
  | 'checkbox'
  | 'progressBar'
  | 'spinner'
  | 'textInput'
  | 'dropdown'
  | 'table'
  | 'keyboard'
  | 'canvas'
  | 'frameView';

export interface WidgetPresetSpec {
  presetId: WidgetPresetId;
  nodeType: JsonUiNodeType;
  label: string;
  category: WidgetPaletteCategory;
  shortcut?: string;
  defaultWidth: number;
  defaultHeight: number;
  supportsChildren: boolean;
  description: string;
  buildNode: (
    id: string,
    opts?: { width?: number; height?: number; inFlexParent?: boolean; x?: number; y?: number },
  ) => JsonUiNode;
}

function buildPlacement(
  defaultWidth: number,
  defaultHeight: number,
  opts?: { width?: number; height?: number; inFlexParent?: boolean; x?: number; y?: number },
  useWrap = false,
): JsonUiNode['placement'] {
  const w = opts?.width ?? defaultWidth;
  const h = opts?.height ?? defaultHeight;
  const widthSpec = useWrap && opts?.width === undefined ? 'wrap' : `${Math.round(w)}dp`;
  const heightSpec = useWrap && opts?.height === undefined ? 'wrap' : `${Math.round(h)}dp`;
  if (opts?.inFlexParent) {
    return {
      mode: 'flow',
      width: widthSpec,
      height: heightSpec,
    };
  }
  return {
    mode: 'absolute',
    x: `${Math.round(opts?.x ?? 24)}dp`,
    y: `${Math.round(opts?.y ?? 24)}dp`,
    width: widthSpec,
    height: heightSpec,
  };
}

export const WIDGET_PALETTE: WidgetPresetSpec[] = [
  {
    presetId: 'container',
    nodeType: 'container',
    get label() {
      return tr('容器', 'Container');
    },
    category: 'layout',
    shortcut: 'F',
    defaultWidth: 180,
    defaultHeight: 120,
    supportsChildren: true,
    get description() {
      return tr('自由定位或可嵌套的圆角卡片容器', 'Rounded card container supporting freeform or nested layout');
    },
    buildNode: (id, opts) => ({
      type: 'container',
      id,
      style: {
        bgColor: '#121B2B',
        borderColor: '#263654',
        borderWidth: '1dp',
        radius: '14dp',
        padding: '12dp',
      },
      layout: { type: 'none' },
      placement: buildPlacement(180, 120, opts),
      children: [],
    }),
  },
  {
    presetId: 'flex_row',
    nodeType: 'container',
    get label() {
      return tr('横向布局', 'Horizontal Flex');
    },
    category: 'layout',
    defaultWidth: 220,
    defaultHeight: 72,
    supportsChildren: true,
    get description() {
      return tr('横向自动布局容器（支持拖拽重排）', 'Horizontal auto-layout container with drag reordering');
    },
    buildNode: (id, opts) => ({
      type: 'container',
      id,
      style: {
        bgColor: '#121B2B',
        borderColor: '#263654',
        borderWidth: '1dp',
        radius: '12dp',
        padding: '10dp',
      },
      layout: {
        type: 'flex',
        flexFlow: 'row',
        mainAlign: 'start',
        crossAlign: 'center',
        gap: '8dp',
      },
      placement: buildPlacement(220, 72, opts),
      children: [],
    }),
  },
  {
    presetId: 'flex_column',
    nodeType: 'container',
    get label() {
      return tr('纵向布局', 'Vertical Flex');
    },
    category: 'layout',
    defaultWidth: 180,
    defaultHeight: 140,
    supportsChildren: true,
    get description() {
      return tr('纵向自动布局容器（支持拖拽重排）', 'Vertical auto-layout container with drag reordering');
    },
    buildNode: (id, opts) => ({
      type: 'container',
      id,
      style: {
        bgColor: '#121B2B',
        borderColor: '#263654',
        borderWidth: '1dp',
        radius: '12dp',
        padding: '10dp',
      },
      layout: {
        type: 'flex',
        flexFlow: 'column',
        mainAlign: 'start',
        crossAlign: 'stretch',
        gap: '8dp',
      },
      placement: buildPlacement(180, 140, opts),
      children: [],
    }),
  },
  {
    presetId: 'label',
    nodeType: 'label',
    get label() {
      return tr('文本', 'Label');
    },
    category: 'basic',
    shortcut: 'T',
    defaultWidth: 120,
    defaultHeight: 28,
    supportsChildren: false,
    get description() {
      return tr('支持中英混排与字体资源引用的文本标签', 'Text label supporting multilingual glyphs and font references');
    },
    buildNode: (id, opts) => ({
      type: 'label',
      id,
      labelProps: { text: '新建文本' },
      style: {
        font: '${font.zh_CN}',
        fontSize: 16,
        textColor: '#F8FAFC',
      },
      placement: buildPlacement(120, 28, opts, true),
    }),
  },
  {
    presetId: 'button',
    nodeType: 'button',
    get label() {
      return tr('按钮', 'Button');
    },
    category: 'basic',
    shortcut: 'B',
    defaultWidth: 132,
    defaultHeight: 42,
    supportsChildren: true,
    get description() {
      return tr('标准按钮容器（自动内置子文本节点）', 'Standard button container with a built-in child label');
    },
    buildNode: (id, opts) => ({
      type: 'button',
      id,
      style: {
        bgColor: '#0284C7',
        borderColor: '#38BDF8',
        borderWidth: '1dp',
        radius: '10dp',
        paddingLeft: '14dp',
        paddingRight: '14dp',
      },
      stateStyles: {
        pressed: {
          bgColor: '#0369A1',
        },
      },
      layout: {
        type: 'flex',
        flexFlow: 'row',
        mainAlign: 'center',
        crossAlign: 'center',
      },
      placement: buildPlacement(132, 42, opts),
      events: [{ type: 'clicked', action: `${id}_clicked` }],
      children: [
        {
          type: 'label',
          id: `${id}_lbl`,
          labelProps: { text: '按钮操作' },
          style: {
            font: '${font.zh_CN}',
            fontSize: 14,
            textColor: '#F8FAFC',
          },
          placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
        },
      ],
    }),
  },
  {
    presetId: 'image',
    nodeType: 'image',
    get label() {
      return tr('图片', 'Image');
    },
    category: 'basic',
    shortcut: 'I',
    defaultWidth: 64,
    defaultHeight: 64,
    supportsChildren: false,
    get description() {
      return tr('位图图像控件（支持本地 PNG/JPG 上传与着色）', 'Bitmap image widget supporting local PNG/JPG uploads and tinting');
    },
    buildNode: (id, opts) => ({
      type: 'image',
      id,
      imageProps: {
        src: '${image.studio_placeholder}',
        innerAlign: 'contain',
      },
      placement: buildPlacement(64, 64, opts),
    }),
  },
  {
    presetId: 'line',
    nodeType: 'line',
    get label() {
      return tr('折线', 'Line');
    },
    category: 'basic',
    shortcut: 'L',
    defaultWidth: 140,
    defaultHeight: 40,
    supportsChildren: false,
    get description() {
      return tr('矢量折线/分隔线控件', 'Vector polyline or divider widget');
    },
    buildNode: (id, opts) => {
      const w = Math.round(opts?.width ?? 140);
      const h = Math.round(opts?.height ?? 40);
      return {
        type: 'line',
        id,
        lineProps: {
          points: [
            { x: 0, y: Math.round(h / 2) },
            { x: Math.round(w * 0.4), y: Math.max(2, Math.round(h * 0.2)) },
            { x: w, y: Math.round(h * 0.8) },
          ],
        },
        style: {
          lineColor: '#38BDF8',
          lineWidth: '3dp',
        },
        placement: buildPlacement(w, h, opts),
      };
    },
  },
  {
    presetId: 'switch',
    nodeType: 'switch',
    get label() {
      return tr('开关', 'Switch');
    },
    category: 'input',
    defaultWidth: 52,
    defaultHeight: 28,
    supportsChildren: false,
    get description() {
      return tr('圆角滑动开关（默认自带状态切换与事件上报）', 'Rounded toggle switch with built-in state and event reporting');
    },
    buildNode: (id, opts) => ({
      type: 'switch',
      id,
      toggleProps: { checked: true },
      style: {
        bgColor: '#334155',
        radius: '14dp',
      },
      partStyles: {
        indicator: {
          style: {
            bgColor: '#334155',
            radius: '14dp',
          },
          stateStyles: {
            checked: { bgColor: '#34D399' },
          },
        },
        knob: {
          style: {
            bgColor: '#F8FAFC',
            radius: '12dp',
          },
        },
      },
      events: [{ type: 'valueChanged', action: `${id}_changed` }],
      placement: buildPlacement(52, 28, opts),
    }),
  },
  {
    presetId: 'checkbox',
    nodeType: 'checkbox',
    get label() {
      return tr('复选框', 'Checkbox');
    },
    category: 'input',
    defaultWidth: 132,
    defaultHeight: 28,
    supportsChildren: false,
    get description() {
      return tr('带文本标签的勾选控件', 'Checkbox control with an inline text label');
    },
    buildNode: (id, opts) => ({
      type: 'checkbox',
      id,
      labelProps: { text: '启用选项' },
      toggleProps: { checked: true },
      style: {
        font: '${font.zh_CN}',
        fontSize: 14,
        textColor: '#F8FAFC',
      },
      events: [{ type: 'valueChanged', action: `${id}_changed` }],
      placement: buildPlacement(132, 28, opts, true),
    }),
  },
  {
    presetId: 'slider',
    nodeType: 'slider',
    get label() {
      return tr('滑条', 'Slider');
    },
    category: 'input',
    defaultWidth: 180,
    defaultHeight: 16,
    supportsChildren: false,
    get description() {
      return tr('带渐进轨道与手柄的滑块', 'Range slider with gradient track and draggable knob');
    },
    buildNode: (id, opts) => ({
      type: 'slider',
      id,
      rangeProps: { min: 0, max: 100, value: 64, step: 1 },
      style: {
        bgColor: '#1E293B',
        radius: '8dp',
      },
      partStyles: {
        indicator: {
          style: {
            bgColor: '#0284C7',
            bgGradientColor: '#38BDF8',
            bgGradientDirection: 'horizontal',
            radius: '8dp',
          },
        },
        knob: {
          style: {
            bgColor: '#F8FAFC',
            radius: '10dp',
          },
        },
      },
      events: [{ type: 'valueChanged', action: `${id}_changed` }],
      placement: buildPlacement(180, 16, opts),
    }),
  },
  {
    presetId: 'textInput',
    nodeType: 'textInput',
    get label() {
      return tr('输入框', 'Text Input');
    },
    category: 'input',
    defaultWidth: 180,
    defaultHeight: 38,
    supportsChildren: false,
    get description() {
      return tr('单行或多行文本输入框', 'Single-line or multi-line text input field');
    },
    buildNode: (id, opts) => ({
      type: 'textInput',
      id,
      textInputProps: {
        text: '',
        placeholder: '请输入内容...',
        password: false,
        multiline: false,
        maxLength: 64,
      },
      style: {
        bgColor: '#0F172A',
        borderColor: '#334155',
        borderWidth: '1dp',
        radius: '8dp',
        font: '${font.zh_CN}',
        fontSize: 14,
        textColor: '#F8FAFC',
      },
      placement: buildPlacement(180, 38, opts),
    }),
  },
  {
    presetId: 'dropdown',
    nodeType: 'dropdown',
    get label() {
      return tr('下拉框', 'Dropdown');
    },
    category: 'input',
    defaultWidth: 150,
    defaultHeight: 36,
    supportsChildren: false,
    get description() {
      return tr('下拉菜单选择器', 'Dropdown option selector');
    },
    buildNode: (id, opts) => ({
      type: 'dropdown',
      id,
      dropdownProps: {
        options: ['自动模式', '强力制冷', '静音节能'],
        selectedIndex: 0,
      },
      style: {
        bgColor: '#1E293B',
        borderColor: '#334155',
        borderWidth: '1dp',
        radius: '8dp',
        font: '${font.zh_CN}',
        fontSize: 14,
        textColor: '#F8FAFC',
      },
      placement: buildPlacement(150, 36, opts),
    }),
  },
  {
    presetId: 'arc',
    nodeType: 'arc',
    get label() {
      return tr('圆弧仪表', 'Arc Gauge');
    },
    category: 'data',
    defaultWidth: 120,
    defaultHeight: 120,
    supportsChildren: false,
    get description() {
      return tr('支持两色分段渐变与圆角端点的弧形控件', 'Arc gauge supporting two-color segmented gradients and rounded caps');
    },
    buildNode: (id, opts) => ({
      type: 'arc',
      id,
      rangeProps: { min: 0, max: 100, value: 72, step: 1 },
      style: {
        arcColor: '#1E293B',
        arcWidth: '10dp',
        arcRounded: true,
      },
      partStyles: {
        indicator: {
          style: {
            arcColor: '#38BDF8',
            arcGradientColor: '#34D399',
            arcWidth: '10dp',
            arcRounded: true,
            arcGradientSegments: 32,
          },
        },
        knob: {
          style: {
            bgColor: '#F8FAFC',
            radius: '8dp',
          },
        },
      },
      placement: buildPlacement(120, 120, opts),
    }),
  },
  {
    presetId: 'progressBar',
    nodeType: 'progressBar',
    get label() {
      return tr('进度条', 'Progress Bar');
    },
    category: 'data',
    defaultWidth: 180,
    defaultHeight: 12,
    supportsChildren: false,
    get description() {
      return tr('水平进度指示条', 'Horizontal progress indicator bar');
    },
    buildNode: (id, opts) => ({
      type: 'progressBar',
      id,
      rangeProps: { min: 0, max: 100, value: 65, step: 1 },
      style: {
        bgColor: '#1E293B',
        radius: '6dp',
      },
      partStyles: {
        indicator: {
          style: {
            bgColor: '#10B981',
            bgGradientColor: '#34D399',
            bgGradientDirection: 'horizontal',
            radius: '6dp',
          },
        },
      },
      placement: buildPlacement(180, 12, opts),
    }),
  },
  {
    presetId: 'spinner',
    nodeType: 'spinner',
    get label() {
      return tr('加载环', 'Spinner');
    },
    category: 'data',
    defaultWidth: 44,
    defaultHeight: 44,
    supportsChildren: false,
    get description() {
      return tr('环形旋转等待指示器', 'Circular rotating loading indicator');
    },
    buildNode: (id, opts) => ({
      type: 'spinner',
      id,
      style: {
        arcColor: '#1E293B',
        arcWidth: '5dp',
      },
      partStyles: {
        indicator: {
          style: {
            arcColor: '#38BDF8',
            arcWidth: '5dp',
          },
        },
      },
      placement: buildPlacement(44, 44, opts),
    }),
  },
  {
    presetId: 'table',
    nodeType: 'table',
    get label() {
      return tr('表格', 'Table');
    },
    category: 'data',
    defaultWidth: 220,
    defaultHeight: 108,
    supportsChildren: false,
    get description() {
      return tr('二维结构化数据表格', 'Two-dimensional structured data table');
    },
    buildNode: (id, opts) => ({
      type: 'table',
      id,
      tableProps: {
        rows: 2,
        columns: 2,
        cells: [
          { row: 0, column: 0, text: '传感器' },
          { row: 0, column: 1, text: '状态' },
          { row: 1, column: 0, text: '客厅' },
          { row: 1, column: 1, text: '23.5°C' },
        ],
      },
      style: {
        font: '${font.zh_CN}',
        fontSize: 13,
        bgColor: '#121B2B',
        borderColor: '#334155',
        borderWidth: '1dp',
        textColor: '#E2E8F0',
      },
      placement: buildPlacement(220, 108, opts),
    }),
  },
  {
    presetId: 'keyboard',
    nodeType: 'keyboard',
    get label() {
      return tr('键盘', 'Keyboard');
    },
    category: 'input',
    defaultWidth: 320,
    defaultHeight: 148,
    supportsChildren: false,
    get description() {
      return tr('屏幕软键盘控件', 'On-screen soft keyboard widget');
    },
    buildNode: (id, opts) => ({
      type: 'keyboard',
      id,
      keyboardProps: {
        mode: 'text',
        popovers: true,
      },
      placement: buildPlacement(320, 148, opts),
    }),
  },
  {
    presetId: 'canvas',
    nodeType: 'canvas',
    get label() {
      return tr('画布', 'Canvas');
    },
    category: 'data',
    defaultWidth: 96,
    defaultHeight: 64,
    supportsChildren: false,
    get description() {
      return tr('声明式像素命令画布', 'Declarative pixel command canvas');
    },
    buildNode: (id, opts) => ({
      type: 'canvas',
      id,
      canvasProps: {
        commands: [
          { type: 'fill', color: '#1E293B' },
          { type: 'pixel', x: 8, y: 8, width: 0, height: 0, color: '#38BDF8' },
        ],
      },
      placement: buildPlacement(96, 64, opts),
    }),
  },
  {
    presetId: 'frameView',
    nodeType: 'frameView',
    get label() {
      return tr('帧视图', 'Frame View');
    },
    category: 'data',
    defaultWidth: 160,
    defaultHeight: 120,
    supportsChildren: false,
    get description() {
      return tr('外部视频/离屏帧缓冲区绑定视图', 'External video or off-screen framebuffer view');
    },
    buildNode: (id, opts) => ({
      type: 'frameView',
      id,
      frameViewProps: {
        autoRegisterOutput: true,
        outputName: '',
        colorFormat: 'RGB565',
      },
      style: {
        bgColor: '#0F172A',
        borderColor: '#334155',
        borderWidth: '1dp',
      },
      placement: buildPlacement(160, 120, opts),
    }),
  },
];

export function getWidgetPreset(presetId: WidgetPresetId): WidgetPresetSpec {
  return WIDGET_PALETTE.find((p) => p.presetId === presetId) ?? WIDGET_PALETTE[0];
}

// --- Pure zero-dependency PNG generator for built-in placeholder icon (valid RGBA PNG for LVGL LodePNG) ---

let cachedPlaceholderPng: Uint8Array | null = null;

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < bytes.length; i++) {
    s1 = (s1 + bytes[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return chunk;
}

/**
 * Inspect PNG header bytes to verify AOT V1 constraints:
 * non-interlaced (interlaceMethod === 0) and 8-bit depth (bitDepth === 8).
 */
export function inspectPngHeader(bytes: Uint8Array): {
  isPng: boolean;
  width: number;
  height: number;
  bitDepth: number;
  interlaceMethod: number;
} {
  if (
    bytes.length < 29 ||
    bytes[0] !== 137 ||
    bytes[1] !== 80 ||
    bytes[2] !== 78 ||
    bytes[3] !== 71 ||
    bytes[12] !== 73 || // 'I'
    bytes[13] !== 72 || // 'H'
    bytes[14] !== 68 || // 'D'
    bytes[15] !== 82 // 'R'
  ) {
    return { isPng: false, width: 0, height: 0, bitDepth: 0, interlaceMethod: 0 };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    isPng: true,
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
    bitDepth: bytes[24],
    interlaceMethod: bytes[28],
  };
}

/**
 * Encode arbitrary RGBA pixel buffer into a valid non-interlaced 8-bit RGBA PNG
 * using multi-block uncompressed zlib stored blocks so any JPEG/interlaced upload
 * converts cleanly into AOT V1 compliant PNG without external dependencies.
 */
export function encodeRgbaToPng(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
): Uint8Array {
  const stride = 1 + width * 4;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter: None
    const srcStart = y * width * 4;
    raw.set(rgba.subarray(srcStart, srcStart + width * 4), rowOff + 1);
  }

  const MAX_BLOCK = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / MAX_BLOCK));
  const zlibLen = 2 + raw.length + blockCount * 5 + 4;
  const zlib = new Uint8Array(zlibLen);
  zlib[0] = 0x78;
  zlib[1] = 0x01;

  let zPos = 2;
  let rPos = 0;
  for (let b = 0; b < blockCount; b++) {
    const isFinal = b === blockCount - 1;
    const len = Math.min(MAX_BLOCK, raw.length - rPos);
    const nlen = ~len & 0xffff;
    zlib[zPos++] = isFinal ? 0x01 : 0x00;
    zlib[zPos++] = len & 0xff;
    zlib[zPos++] = (len >>> 8) & 0xff;
    zlib[zPos++] = nlen & 0xff;
    zlib[zPos++] = (nlen >>> 8) & 0xff;
    zlib.set(raw.subarray(rPos, rPos + len), zPos);
    zPos += len;
    rPos += len;
  }

  const adler = adler32(raw);
  new DataView(zlib.buffer).setUint32(zPos, adler, false);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0; // non-interlaced

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', zlib);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(sig.length + ihdrChunk.length + idatChunk.length + iendChunk.length);
  let off = 0;
  for (const part of [sig, ihdrChunk, idatChunk, iendChunk]) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

/**
 * Generates a crisp 64x64 RGBA PNG graphic (dark slate card with glowing cyan mountain/sun emblem)
 * using uncompressed zlib deflate blocks so it decodes identically in LVGL LodePNG & browsers.
 */
export function getBuiltInPlaceholderPng(): Uint8Array {
  if (cachedPlaceholderPng) return cachedPlaceholderPng;

  const w = 64;
  const h = 64;
  const rgba = new Uint8Array(w * h * 4);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = (y * w + x) * 4;
      const isBorder = x < 2 || x >= w - 2 || y < 2 || y >= h - 2;
      const dSun = Math.hypot(x - 20, y - 20);
      const inMtn1 = y >= 24 && y <= 50 && x >= 10 && x <= 42 && y >= 50 - (16 - Math.abs(x - 26));
      const inMtn2 = y >= 30 && y <= 50 && x >= 26 && x <= 54 && y >= 50 - (14 - Math.abs(x - 40));

      if (isBorder) {
        rgba[px] = 56;
        rgba[px + 1] = 189;
        rgba[px + 2] = 248;
        rgba[px + 3] = 255;
      } else if (dSun <= 5.5) {
        rgba[px] = 251;
        rgba[px + 1] = 191;
        rgba[px + 2] = 36;
        rgba[px + 3] = 255;
      } else if (inMtn2) {
        rgba[px] = 52;
        rgba[px + 1] = 211;
        rgba[px + 2] = 153;
        rgba[px + 3] = 255;
      } else if (inMtn1) {
        rgba[px] = 56;
        rgba[px + 1] = 189;
        rgba[px + 2] = 248;
        rgba[px + 3] = 255;
      } else {
        rgba[px] = 18;
        rgba[px + 1] = 27;
        rgba[px + 2] = 43;
        rgba[px + 3] = 255;
      }
    }
  }

  cachedPlaceholderPng = encodeRgbaToPng(rgba, w, h);
  return cachedPlaceholderPng;
}
