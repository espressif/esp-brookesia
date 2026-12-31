import type { JsonUiPackageBundle, StudioSidecarMeta } from './types.ts';
import {
  createProductCardTemplates,
  makeProductVectorIcon,
  PRODUCT_ICON_STROKES,
} from './smart-home-product-cards.ts';

interface StrokePoint {
  x: number;
  y: number;
}

interface VectorStroke {
  id?: string;
  points: StrokePoint[];
  color: string;
  width?: number;
}

// Pure JSON UI 0.1.1 vector icon builder (`type: 'line'`) — crisp anti-aliased strokes,
// 100% identical across WASM preview & ESP32-P4 AOT firmware, zero external font/image dependency.
const makeVectorIcon = (id: string, size: number, strokes: VectorStroke[]) => ({
  type: 'container',
  id,
  commonProps: { clickable: false },
  style: { borderWidth: '0dp', padding: '0dp' },
  placement: { mode: 'flow', width: `${size}dp`, height: `${size}dp` },
  children: strokes.map((stroke, idx) => ({
    type: 'line',
    id: stroke.id ?? `${id}_s${idx + 1}`,
    commonProps: { clickable: false },
    lineProps: { points: stroke.points },
    style: {
      lineColor: stroke.color,
      lineWidth: `${stroke.width ?? 2}dp`,
    },
    placement: { mode: 'absolute', x: 0, y: 0, width: `${size}dp`, height: `${size}dp` },
  })),
});

// Standard 20x20 / 18x18 / 16x16 vector icon stroke definitions
const ICON_STROKES = {
  home20: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 2, y: 10 },
        { x: 10, y: 3 },
        { x: 18, y: 10 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 4, y: 9 },
        { x: 4, y: 17 },
        { x: 8, y: 17 },
        { x: 8, y: 13 },
        { x: 12, y: 13 },
        { x: 12, y: 17 },
        { x: 16, y: 17 },
        { x: 16, y: 9 },
      ],
      color,
      width: 2,
    },
  ],
  climate20: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 8, y: 3 },
        { x: 8, y: 11 },
        { x: 6, y: 13 },
        { x: 7, y: 16 },
        { x: 10, y: 17 },
        { x: 13, y: 16 },
        { x: 14, y: 13 },
        { x: 12, y: 11 },
        { x: 12, y: 3 },
        { x: 8, y: 3 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 10, y: 8 },
        { x: 10, y: 14 },
      ],
      color,
      width: 2,
    },
  ],
  cards20: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 3, y: 4 },
        { x: 17, y: 4 },
        { x: 17, y: 9 },
        { x: 3, y: 9 },
        { x: 3, y: 4 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 3, y: 12 },
        { x: 9, y: 12 },
        { x: 9, y: 17 },
        { x: 3, y: 17 },
        { x: 3, y: 12 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 11, y: 12 },
        { x: 17, y: 12 },
        { x: 17, y: 17 },
        { x: 11, y: 17 },
        { x: 11, y: 12 },
      ],
      color,
      width: 2,
    },
  ],
  settings20: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 3, y: 6 },
        { x: 17, y: 6 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 7, y: 3 },
        { x: 7, y: 9 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 3, y: 14 },
        { x: 17, y: 14 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 13, y: 11 },
        { x: 13, y: 17 },
      ],
      color,
      width: 2,
    },
  ],
  power16: (color: string): VectorStroke[] => [
    {
      id: 'pwr_arc',
      points: [
        { x: 5, y: 4 },
        { x: 2, y: 7 },
        { x: 2, y: 11 },
        { x: 5, y: 14 },
        { x: 11, y: 14 },
        { x: 14, y: 11 },
        { x: 14, y: 7 },
        { x: 11, y: 4 },
      ],
      color,
      width: 2,
    },
    {
      id: 'pwr_stem',
      points: [
        { x: 8, y: 2 },
        { x: 8, y: 8 },
      ],
      color,
      width: 2,
    },
  ],
  bulb20: (color: string): VectorStroke[] => [
    {
      id: 'bulb_glass',
      points: [
        { x: 7, y: 14 },
        { x: 7, y: 12 },
        { x: 4, y: 9 },
        { x: 4, y: 6 },
        { x: 7, y: 3 },
        { x: 13, y: 3 },
        { x: 16, y: 6 },
        { x: 16, y: 9 },
        { x: 13, y: 12 },
        { x: 13, y: 14 },
        { x: 7, y: 14 },
      ],
      color,
      width: 2,
    },
    {
      id: 'bulb_base',
      points: [
        { x: 8, y: 17 },
        { x: 12, y: 17 },
      ],
      color,
      width: 2,
    },
  ],
  snowflake20: (color: string): VectorStroke[] => [
    {
      id: 'snow_v',
      points: [
        { x: 10, y: 2 },
        { x: 10, y: 18 },
      ],
      color,
      width: 2,
    },
    {
      id: 'snow_d1',
      points: [
        { x: 3, y: 6 },
        { x: 17, y: 14 },
      ],
      color,
      width: 2,
    },
    {
      id: 'snow_d2',
      points: [
        { x: 17, y: 6 },
        { x: 3, y: 14 },
      ],
      color,
      width: 2,
    },
  ],
  blinds20: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 3, y: 4 },
        { x: 17, y: 4 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 3, y: 9 },
        { x: 17, y: 9 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 3, y: 14 },
        { x: 17, y: 14 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 10, y: 14 },
        { x: 10, y: 18 },
      ],
      color,
      width: 2,
    },
  ],
  sun20: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 7, y: 7 },
        { x: 10, y: 5 },
        { x: 13, y: 7 },
        { x: 15, y: 10 },
        { x: 13, y: 13 },
        { x: 10, y: 15 },
        { x: 7, y: 13 },
        { x: 5, y: 10 },
        { x: 7, y: 7 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 10, y: 1 },
        { x: 10, y: 3 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 10, y: 17 },
        { x: 10, y: 19 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 1, y: 10 },
        { x: 3, y: 10 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 17, y: 10 },
        { x: 19, y: 10 },
      ],
      color,
      width: 2,
    },
  ],
  fan20: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 10, y: 10 },
        { x: 7, y: 4 },
        { x: 11, y: 3 },
        { x: 12, y: 7 },
        { x: 10, y: 10 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 10, y: 10 },
        { x: 17, y: 11 },
        { x: 16, y: 15 },
        { x: 12, y: 13 },
        { x: 10, y: 10 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 10, y: 10 },
        { x: 4, y: 14 },
        { x: 3, y: 10 },
        { x: 7, y: 9 },
        { x: 10, y: 10 },
      ],
      color,
      width: 2,
    },
  ],
  speaker20: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 3, y: 8 },
        { x: 7, y: 8 },
        { x: 11, y: 4 },
        { x: 11, y: 16 },
        { x: 7, y: 12 },
        { x: 3, y: 12 },
        { x: 3, y: 8 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 14, y: 7 },
        { x: 16, y: 10 },
        { x: 14, y: 13 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 17, y: 5 },
        { x: 19, y: 10 },
        { x: 17, y: 15 },
      ],
      color,
      width: 2,
    },
  ],
  wifi20: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 2, y: 8 },
        { x: 6, y: 5 },
        { x: 10, y: 4 },
        { x: 14, y: 5 },
        { x: 18, y: 8 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 5, y: 12 },
        { x: 10, y: 9 },
        { x: 15, y: 12 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 9, y: 16 },
        { x: 11, y: 16 },
      ],
      color,
      width: 3,
    },
  ],
  display20: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 2, y: 4 },
        { x: 18, y: 4 },
        { x: 18, y: 14 },
        { x: 2, y: 14 },
        { x: 2, y: 4 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 7, y: 17 },
        { x: 13, y: 17 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 10, y: 14 },
        { x: 10, y: 17 },
      ],
      color,
      width: 2,
    },
  ],
  pulse20: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 2, y: 10 },
        { x: 6, y: 10 },
        { x: 8, y: 4 },
        { x: 12, y: 16 },
        { x: 14, y: 10 },
        { x: 18, y: 10 },
      ],
      color,
      width: 2,
    },
  ],
  // 18x18 sensor & scene icons (all strictly 2 strokes `ico_a` + `ico_b` so templateRef overrides swap shapes!)
  thermo18: (color: string): VectorStroke[] => [
    {
      id: 'ico_a',
      points: [
        { x: 7, y: 2 },
        { x: 7, y: 10 },
        { x: 5, y: 12 },
        { x: 6, y: 15 },
        { x: 9, y: 16 },
        { x: 12, y: 15 },
        { x: 13, y: 12 },
        { x: 11, y: 10 },
        { x: 11, y: 2 },
        { x: 7, y: 2 },
      ],
      color,
      width: 2,
    },
    {
      id: 'ico_b',
      points: [
        { x: 9, y: 7 },
        { x: 9, y: 13 },
      ],
      color,
      width: 2,
    },
  ],
  droplet18Points: {
    a: [
      { x: 9, y: 2 },
      { x: 14, y: 9 },
      { x: 14, y: 13 },
      { x: 11, y: 16 },
      { x: 7, y: 16 },
      { x: 4, y: 13 },
      { x: 4, y: 9 },
      { x: 9, y: 2 },
    ],
    b: [
      { x: 7, y: 12 },
      { x: 8, y: 14 },
    ],
  },
  wind18Points: {
    a: [
      { x: 2, y: 6 },
      { x: 12, y: 6 },
      { x: 14, y: 4 },
      { x: 12, y: 3 },
    ],
    b: [
      { x: 2, y: 11 },
      { x: 15, y: 11 },
      { x: 16, y: 13 },
      { x: 14, y: 14 },
    ],
  },
  shieldCheck18Points: {
    a: [
      { x: 9, y: 2 },
      { x: 15, y: 5 },
      { x: 15, y: 10 },
      { x: 9, y: 16 },
      { x: 3, y: 10 },
      { x: 3, y: 5 },
      { x: 9, y: 2 },
    ],
    b: [
      { x: 6, y: 9 },
      { x: 8, y: 11 },
      { x: 12, y: 7 },
    ],
  },
  sunrise18: (color: string): VectorStroke[] => [
    {
      id: 'ico_a',
      points: [
        { x: 2, y: 13 },
        { x: 16, y: 13 },
      ],
      color,
      width: 2,
    },
    {
      id: 'ico_b',
      points: [
        { x: 5, y: 13 },
        { x: 6, y: 8 },
        { x: 9, y: 6 },
        { x: 12, y: 8 },
        { x: 13, y: 13 },
      ],
      color,
      width: 2,
    },
  ],
  play18Points: {
    a: [
      { x: 6, y: 4 },
      { x: 15, y: 9 },
      { x: 6, y: 14 },
      { x: 6, y: 4 },
    ],
    b: [
      { x: 3, y: 4 },
      { x: 3, y: 14 },
    ],
  },
  // 14x14 / 16x16 mini control & status pill icons
  sun14: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 5, y: 5 },
        { x: 7, y: 4 },
        { x: 9, y: 5 },
        { x: 10, y: 7 },
        { x: 9, y: 9 },
        { x: 7, y: 10 },
        { x: 5, y: 9 },
        { x: 4, y: 7 },
        { x: 5, y: 5 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 7, y: 1 },
        { x: 7, y: 2 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 7, y: 12 },
        { x: 7, y: 13 },
      ],
      color,
      width: 2,
    },
  ],
  thermo14: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 7, y: 2 },
        { x: 7, y: 11 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 5, y: 10 },
        { x: 7, y: 12 },
        { x: 9, y: 10 },
        { x: 7, y: 8 },
        { x: 5, y: 10 },
      ],
      color,
      width: 2,
    },
  ],
  clock14: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 4, y: 2 },
        { x: 10, y: 2 },
        { x: 12, y: 4 },
        { x: 12, y: 10 },
        { x: 10, y: 12 },
        { x: 4, y: 12 },
        { x: 2, y: 10 },
        { x: 2, y: 4 },
        { x: 4, y: 2 },
      ],
      color,
      width: 1,
    },
    {
      points: [
        { x: 7, y: 4 },
        { x: 7, y: 7 },
        { x: 10, y: 7 },
      ],
      color,
      width: 2,
    },
  ],
  chevRight12: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 4, y: 2 },
        { x: 8, y: 6 },
        { x: 4, y: 10 },
      ],
      color,
      width: 2,
    },
  ],
  chevLeft12: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 8, y: 2 },
        { x: 4, y: 6 },
        { x: 8, y: 10 },
      ],
      color,
      width: 2,
    },
  ],
  chevDown14: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 3, y: 5 },
        { x: 7, y: 9 },
        { x: 11, y: 5 },
      ],
      color,
      width: 2,
    },
  ],
  chevUp14: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 3, y: 9 },
        { x: 7, y: 5 },
        { x: 11, y: 9 },
      ],
      color,
      width: 2,
    },
  ],
  stopBars14: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 5, y: 3 },
        { x: 5, y: 11 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 9, y: 3 },
        { x: 9, y: 11 },
      ],
      color,
      width: 2,
    },
  ],
  prev16: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 3, y: 3 },
        { x: 3, y: 13 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 13, y: 3 },
        { x: 6, y: 8 },
        { x: 13, y: 13 },
        { x: 13, y: 3 },
      ],
      color,
      width: 2,
    },
  ],
  next16: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 3, y: 3 },
        { x: 10, y: 8 },
        { x: 3, y: 13 },
        { x: 3, y: 3 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 13, y: 3 },
        { x: 13, y: 13 },
      ],
      color,
      width: 2,
    },
  ],
  minus14: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 2, y: 7 },
        { x: 12, y: 7 },
      ],
      color,
      width: 2,
    },
  ],
  plus14: (color: string): VectorStroke[] => [
    {
      points: [
        { x: 2, y: 7 },
        { x: 12, y: 7 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 7, y: 2 },
        { x: 7, y: 12 },
      ],
      color,
      width: 2,
    },
  ],
};

type NavTabKey = 'home' | 'rooms' | 'climate' | 'security' | 'appliances' | 'cards' | 'settings';

interface NavTabConfig {
  key: NavTabKey;
  label: string;
  screenId: string;
  displayName: string;
  prefix: string;
}

// Extensible left navigation rail registry: add a new scenario tab here and its
// rail button + full screenFlow transitions are generated automatically.
const NAV_TABS: readonly NavTabConfig[] = [
  {
    key: 'home',
    label: 'Home',
    screenId: 'smart_home_dashboard',
    displayName: '智能家居首页',
    prefix: 'home',
  },
  {
    key: 'rooms',
    label: 'Rooms',
    screenId: 'rooms_hub',
    displayName: '房间与能耗天气',
    prefix: 'rooms',
  },
  {
    key: 'climate',
    label: 'Climate',
    screenId: 'climate_air_hub',
    displayName: '气候与空气净化',
    prefix: 'clim',
  },
  {
    key: 'security',
    label: 'Security',
    screenId: 'security_doorbell',
    displayName: '门铃与安防',
    prefix: 'sec',
  },
  {
    key: 'appliances',
    label: 'Devices',
    screenId: 'appliances_media',
    displayName: '智能家电与影音',
    prefix: 'dev',
  },
  {
    key: 'cards',
    label: 'Cards',
    screenId: 'minimalist_cards',
    displayName: 'Minimalist 卡片画廊',
    prefix: 'cards',
  },
  {
    key: 'settings',
    label: 'Settings',
    screenId: 'system_settings',
    displayName: '系统与面板设置',
    prefix: 'set',
  },
];

const resolveNavAction = (
  fromKey: NavTabKey,
  fromPrefix: string,
  toKey: NavTabKey,
): string | undefined => {
  if (fromKey === toKey) return undefined;
  // Preserve E2E contract action names for Home <-> Cards
  if (fromKey === 'home' && toKey === 'cards') return 'open_cards_gallery_nav';
  if (fromKey === 'cards' && toKey === 'home') return 'back_home_nav';
  return `${fromPrefix}_to_${toKey}`;
};

const buildNavTransitions = () => {
  const transitions: Array<{ from: string[]; action: string; to: string }> = [
    { from: ['smart_home_dashboard'], action: 'open_cards_gallery_btn', to: 'minimalist_cards' },
    { from: ['minimalist_cards'], action: 'back_home_btn', to: 'smart_home_dashboard' },
  ];
  for (const fromTab of NAV_TABS) {
    for (const toTab of NAV_TABS) {
      const action = resolveNavAction(fromTab.key, fromTab.prefix, toTab.key);
      if (action) {
        transitions.push({ from: [fromTab.screenId], action, to: toTab.screenId });
      }
    }
  }
  return transitions;
};

const makeBrandTile = (idPrefix: string) => ({
  type: 'container',
  id: `${idPrefix}_brand_tile`,
  style: {
    bgColor: '${constant.colors.darkPill}',
    radius: '14dp',
    borderWidth: '0dp',
    padding: '10dp',
  },
  layout: {
    type: 'flex',
    flexFlow: 'column',
    mainAlign: 'spaceBetween',
    crossAlign: 'stretch',
    gap: '6dp',
  },
  placement: { mode: 'flow', width: '44dp', height: '44dp' },
  children: [
    {
      type: 'container',
      id: `${idPrefix}_brand_row_top`,
      style: { borderWidth: '0dp', padding: '0dp' },
      layout: { type: 'flex', flexFlow: 'row', mainAlign: 'spaceBetween', crossAlign: 'center' },
      placement: { mode: 'flow', width: 'match', height: '8dp' },
      children: [
        {
          type: 'container',
          id: `${idPrefix}_dot_tl`,
          style: { bgColor: '#38BDF8', radius: '999dp', borderWidth: '0dp' },
          placement: { mode: 'flow', width: '8dp', height: '8dp' },
        },
        {
          type: 'container',
          id: `${idPrefix}_dot_tr`,
          style: { bgColor: '#FFFFFF', radius: '999dp', borderWidth: '0dp' },
          placement: { mode: 'flow', width: '8dp', height: '8dp' },
        },
      ],
    },
    {
      type: 'container',
      id: `${idPrefix}_brand_row_bot`,
      style: { borderWidth: '0dp', padding: '0dp' },
      layout: { type: 'flex', flexFlow: 'row', mainAlign: 'spaceBetween', crossAlign: 'center' },
      placement: { mode: 'flow', width: 'match', height: '8dp' },
      children: [
        {
          type: 'container',
          id: `${idPrefix}_dot_bl`,
          style: { bgColor: '#34D399', radius: '999dp', borderWidth: '0dp' },
          placement: { mode: 'flow', width: '8dp', height: '8dp' },
        },
        {
          type: 'container',
          id: `${idPrefix}_dot_br`,
          style: { bgColor: '#F59E0B', radius: '999dp', borderWidth: '0dp' },
          placement: { mode: 'flow', width: '8dp', height: '8dp' },
        },
      ],
    },
  ],
});

const makeNavIcon = (id: string, kind: NavTabKey, color: string) => {
  if (kind === 'home') return makeVectorIcon(id, 20, ICON_STROKES.home20(color));
  if (kind === 'rooms') return makeProductVectorIcon(id, 20, PRODUCT_ICON_STROKES.rooms20(color));
  if (kind === 'climate') return makeVectorIcon(id, 20, ICON_STROKES.climate20(color));
  if (kind === 'security')
    return makeProductVectorIcon(id, 20, PRODUCT_ICON_STROKES.shield20(color));
  if (kind === 'appliances')
    return makeProductVectorIcon(id, 20, PRODUCT_ICON_STROKES.appliances20(color));
  if (kind === 'cards') return makeVectorIcon(id, 20, ICON_STROKES.cards20(color));
  return makeVectorIcon(id, 20, ICON_STROKES.settings20(color));
};

const makeRailButton = (
  id: string,
  label: string,
  iconKind: NavTabKey,
  active: boolean,
  action?: string,
) => {
  const fg = active ? '${constant.colors.navActive}' : '${constant.colors.textMuted}';
  return {
    type: 'button',
    id,
    style: {
      bgColor: active ? '${constant.colors.navActiveSoft}' : '${constant.colors.rail}',
      borderColor: active ? '${constant.colors.navActiveBorder}' : '${constant.colors.rail}',
      borderWidth: active ? '1dp' : '0dp',
      radius: '12dp',
      paddingTop: '5dp',
      paddingBottom: '4dp',
      paddingLeft: '4dp',
      paddingRight: '4dp',
    },
    layout: {
      type: 'flex',
      flexFlow: 'column',
      mainAlign: 'center',
      crossAlign: 'center',
      gap: '3dp',
    },
    placement: { mode: 'flow', width: '64dp', height: '50dp' },
    ...(action ? { events: [{ type: 'clicked', action }] } : {}),
    children: [
      makeNavIcon(`${id}_ico`, iconKind, fg),
      {
        type: 'label',
        id: `${id}_lbl`,
        labelProps: { text: label },
        style: { fontSize: 10, textColor: fg },
        placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
      },
    ],
  };
};

// Extensible data-driven sidebar generated from NAV_TABS.
const makeRail = (prefix: string, activeKey: NavTabKey) => {
  return {
    type: 'container',
    id: prefix === 'home' ? 'sidebar_container' : `${prefix}_sidebar`,
    style: {
      bgColor: '${constant.colors.rail}',
      borderWidth: '0dp',
      paddingTop: '12dp',
      paddingBottom: '12dp',
      paddingLeft: '8dp',
      paddingRight: '8dp',
    },
    layout: {
      type: 'flex',
      flexFlow: 'column',
      mainAlign: 'spaceBetween',
      crossAlign: 'center',
      gap: '6dp',
    },
    placement: { mode: 'flow', width: '80dp', height: 'match' },
    children: [
      makeBrandTile(prefix),
      {
        type: 'container',
        id: prefix === 'home' ? 'nav_list' : `${prefix}_nav_list`,
        style: { borderWidth: '0dp', padding: '0dp' },
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'center',
          crossAlign: 'center',
          gap: '6dp',
        },
        placement: { mode: 'flow', width: 'match', height: 'wrap', flexGrow: 1 },
        children: NAV_TABS.map((tab) =>
          makeRailButton(
            `${prefix}_nav_${tab.key}`,
            tab.label,
            tab.key,
            activeKey === tab.key,
            resolveNavAction(activeKey, prefix, tab.key),
          ),
        ),
      },
      {
        type: 'container',
        id: `${prefix}_bus_pill`,
        style: {
          bgColor: '${constant.colors.emeraldSoft}',
          borderColor: '${constant.colors.emeraldBorder}',
          borderWidth: '1dp',
          radius: '999dp',
          paddingTop: '4dp',
          paddingBottom: '4dp',
          paddingLeft: '8dp',
          paddingRight: '8dp',
        },
        layout: {
          type: 'flex',
          flexFlow: 'row',
          mainAlign: 'center',
          crossAlign: 'center',
          gap: '5dp',
        },
        placement: { mode: 'flow', width: '60dp', height: '24dp' },
        children: [
          {
            type: 'container',
            id: `${prefix}_bus_dot`,
            style: { bgColor: '${constant.colors.emerald}', radius: '999dp', borderWidth: '0dp' },
            placement: { mode: 'flow', width: '6dp', height: '6dp' },
          },
          {
            type: 'label',
            id: `${prefix}_bus_lbl`,
            labelProps: { text: 'Bus' },
            style: { fontSize: 10, textColor: '${constant.colors.emeraldText}' },
            placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
          },
        ],
      },
    ],
  };
};

const makeClockPill = (idPrefix: string) => ({
  type: 'container',
  id: `${idPrefix}_clock_pill`,
  style: {
    bgColor: '${constant.colors.darkPill}',
    borderWidth: '0dp',
    radius: '999dp',
    paddingLeft: '14dp',
    paddingRight: '16dp',
  },
  layout: { type: 'flex', flexFlow: 'row', mainAlign: 'center', crossAlign: 'center', gap: '7dp' },
  placement: { mode: 'flow', width: 'wrap', height: '36dp' },
  children: [
    makeVectorIcon(`${idPrefix}_clock_ico`, 14, ICON_STROKES.clock14('#FFFFFF')),
    {
      type: 'label',
      id: `${idPrefix}_clock_lbl`,
      labelProps: { text: '21:08' },
      style: { fontSize: 14, textColor: '#FFFFFF' },
      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
    },
  ],
});

const makePillButton = (
  id: string,
  text: string,
  active: boolean,
  activeBg: string,
  textColor?: string,
) => ({
  type: 'button',
  id,
  style: {
    bgColor: active ? activeBg : '${constant.colors.sunken}',
    borderWidth: '0dp',
    radius: '999dp',
    padding: '0dp',
  },
  layout: { type: 'flex', flexFlow: 'row', mainAlign: 'center', crossAlign: 'center' },
  placement: { mode: 'flow', width: 'wrap', height: '30dp', flexGrow: 1 },
  children: [
    {
      type: 'label',
      id: `${id}_lbl`,
      labelProps: { text },
      style: {
        fontSize: 12,
        textColor: active ? '#FFFFFF' : (textColor ?? '${constant.colors.textSecondary}'),
      },
      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
    },
  ],
});

const makePowerButton = (id: string, bg: string, border: string, strokeColor: string) => ({
  type: 'button',
  id,
  style: {
    bgColor: bg,
    borderColor: border,
    borderWidth: '1dp',
    radius: '999dp',
    padding: '0dp',
  },
  layout: { type: 'flex', flexFlow: 'row', mainAlign: 'center', crossAlign: 'center' },
  placement: { mode: 'flow', width: '36dp', height: '36dp' },
  children: [makeVectorIcon(`${id}_ico`, 16, ICON_STROKES.power16(strokeColor))],
});

export interface SmartHomeLauncherResolutionOptions {
  board?: string;
  width?: number;
  height?: number;
  boardLabel?: string;
}

export interface SmartHomeBoardPreset {
  target: string;
  width: number;
  height: number;
  boardLabel: string;
}

export const SMART_HOME_BOARD_PRESETS: Record<string, SmartHomeBoardPreset> = {
  esp32_p4x_function_ev: {
    target: 'esp32p4',
    width: 1024,
    height: 600,
    boardLabel: 'ESP32-P4 • 1024x600',
  },
  esp32_s31_korvo1: {
    target: 'esp32s31',
    width: 800,
    height: 480,
    boardLabel: 'ESP32-S31 • 800x480',
  },
  esp32_s31_korvo_1: {
    target: 'esp32s31',
    width: 800,
    height: 480,
    boardLabel: 'ESP32-S31 • 800x480',
  },
};

function markInteractiveProgressBars(node: unknown): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) markInteractiveProgressBars(item);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (obj.type === 'progressBar' || obj.type === 'ProgressBar' || obj.type === 'bar') {
    const existingRange =
      obj.rangeProps && typeof obj.rangeProps === 'object' && !Array.isArray(obj.rangeProps)
        ? (obj.rangeProps as Record<string, unknown>)
        : {};
    if (existingRange.draggable === undefined) {
      obj.rangeProps = { ...existingRange, draggable: true };
    }
    if ('draggable' in obj) {
      delete obj.draggable;
    }
  }
  for (const val of Object.values(obj)) {
    markInteractiveProgressBars(val);
  }
}

const HORIZONTAL_KEYS = new Set([
  'x',
  'width',
  'minWidth',
  'maxWidth',
  'padLeft',
  'padRight',
  'paddingLeft',
  'paddingRight',
  'marginLeft',
  'marginRight',
  'columnGap',
]);
const VERTICAL_KEYS = new Set([
  'y',
  'height',
  'minHeight',
  'maxHeight',
  'padTop',
  'padBottom',
  'paddingTop',
  'paddingBottom',
  'marginTop',
  'marginBottom',
  'rowGap',
]);
const UNIFORM_KEYS = new Set([
  'gap',
  'padding',
  'padAll',
  'radius',
  'borderRadius',
  'arcWidth',
  'lineWidth',
  'borderWidth',
]);

function snapMontserratSize(px: number): number {
  const clamped = Math.max(10, Math.min(36, Math.round(px / 2) * 2));
  return clamped;
}

function scaleSizeToken(val: unknown, factor: number): unknown {
  if (typeof val === 'number' && Number.isFinite(val)) {
    if (val === 0) return 0;
    const scaled = Math.round(val * factor);
    return val > 0 ? Math.max(1, scaled) : Math.min(-1, scaled);
  }
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const obj = val as Record<string, unknown>;
    if (obj.type === 'fixed' && typeof obj.value === 'number') {
      return { ...obj, value: scaleSizeToken(obj.value, factor) };
    }
    if (
      typeof obj.value === 'number' &&
      (obj.unit === 'px' || obj.unit === 'dp' || obj.unit === undefined)
    ) {
      return { ...obj, value: scaleSizeToken(obj.value, factor) };
    }
  }
  if (typeof val === 'string') {
    const m = /^(-?\d+(?:\.\d+)?)(px|dp)$/.exec(val.trim());
    if (m) {
      const n = Number(m[1]);
      const unit = m[2];
      if (n === 0) return `0${unit}`;
      const scaled = Math.round(n * factor);
      return `${n > 0 ? Math.max(1, scaled) : Math.min(-1, scaled)}${unit}`;
    }
  }
  return val;
}

function scaleNodeForResolution(
  obj: unknown,
  sx: number,
  sy: number,
  boardLabel?: string,
): unknown {
  const s = Math.min(sx, sy);
  if (Array.isArray(obj)) {
    return obj.map((item) => scaleNodeForResolution(item, sx, sy, boardLabel));
  }
  if (obj === null || typeof obj !== 'object') {
    if (boardLabel && obj === 'ESP32-P4 • 1024x600') {
      return boardLabel;
    }
    if (boardLabel && obj === 'ESP32-P4 • Matter Local') {
      return `${boardLabel.split('•')[0].trim()} • Matter Local`;
    }
    return obj;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (k === 'points' && Array.isArray(v)) {
      out[k] = v.map((pt) => {
        if (
          Array.isArray(pt) &&
          pt.length === 2 &&
          typeof pt[0] === 'number' &&
          typeof pt[1] === 'number'
        ) {
          return [Math.round(pt[0] * sx), Math.round(pt[1] * sy)];
        }
        if (
          pt &&
          typeof pt === 'object' &&
          typeof (pt as Record<string, unknown>).x === 'number' &&
          typeof (pt as Record<string, unknown>).y === 'number'
        ) {
          return {
            ...(pt as Record<string, unknown>),
            x: Math.round(((pt as Record<string, unknown>).x as number) * sx),
            y: Math.round(((pt as Record<string, unknown>).y as number) * sy),
          };
        }
        return pt;
      });
    } else if (k === 'fontSize' && typeof v === 'number') {
      out[k] = snapMontserratSize(v * s);
    } else if (HORIZONTAL_KEYS.has(k)) {
      out[k] = scaleSizeToken(v, sx);
    } else if (VERTICAL_KEYS.has(k)) {
      out[k] = scaleSizeToken(v, sy);
    } else if (UNIFORM_KEYS.has(k)) {
      out[k] = scaleSizeToken(v, s);
    } else {
      out[k] = scaleNodeForResolution(v, sx, sy, boardLabel);
    }
  }
  return out;
}

export function createSmartHomeLauncherBundle(options?: SmartHomeLauncherResolutionOptions): {
  bundle: JsonUiPackageBundle;
  meta: StudioSidecarMeta;
} {
  const preset = options?.board ? SMART_HOME_BOARD_PRESETS[options.board] : undefined;
  const targetWidth = options?.width ?? preset?.width ?? 1024;
  const targetHeight = options?.height ?? preset?.height ?? 600;
  const resolvedBoardLabel =
    options?.boardLabel ?? preset?.boardLabel ?? `ESP32-S31 • ${targetWidth}x${targetHeight}`;
  const allScreenIds = NAV_TABS.map((t) => t.screenId);

  const files: Record<string, unknown> = {
    'root.json': {
      version: '0.1.1',
      assets: [
        'constants/default.json',
        'styles/launcher.json',
        'templates/card_battery.json',
        'templates/card_light.json',
        'templates/card_climate.json',
        'templates/card_sensor.json',
        'templates/card_scene.json',
        'templates/card_doorbell.json',
        'templates/card_lock.json',
        'templates/card_alarm.json',
        'templates/card_energy.json',
        'templates/card_weather_forecast.json',
        'templates/card_person.json',
        'templates/card_room.json',
        'templates/card_media_player.json',
        'templates/card_thermostat_pro.json',
        'templates/card_air_purifier.json',
        'templates/card_vacuum.json',
        'templates/card_washer.json',
        ...NAV_TABS.map((t) => `screens/${t.screenId}.json`),
        'flows/main.json',
      ],
    },
    ...createProductCardTemplates(),
    'constants/default.json': {
      type: 'constant',
      data: {
        colors: {
          bg: '#E9EEF5',
          rail: '#FFFFFF',
          card: '#FFFFFF',
          sunken: '#F1F5F9',
          sunkenSoft: '#F8FAFC',
          border: '#E2E8F0',
          darkPill: '#0F172A',
          textPrimary: '#0F172A',
          textSecondary: '#475569',
          textMuted: '#64748B',
          navActive: '#2563EB',
          navActiveSoft: '#EFF6FF',
          navActiveBorder: '#BFDBFE',
          amber: '#F59E0B',
          amberSoft: '#FEF3C7',
          amberBorder: '#FDE68A',
          amberText: '#B45309',
          sky: '#0284C7',
          skySoft: '#E0F2FE',
          skyBorder: '#BAE6FD',
          indigo: '#4F46E5',
          indigoSoft: '#EEF2FF',
          indigoBorder: '#C7D2FE',
          emerald: '#10B981',
          emeraldSoft: '#ECFDF5',
          emeraldBorder: '#A7F3D0',
          emeraldText: '#059669',
          teal: '#0D9488',
          tealSoft: '#CCFBF1',
          tealBorder: '#99F6E4',
          rose: '#F43F5E',
          roseSoft: '#FFE4E6',
          roseBorder: '#FECDD3',
          roseText: '#E11D48',
        },
        radius: {
          card: '20dp',
          pill: '999dp',
          control: '12dp',
        },
      },
    },
    'styles/launcher.json': {
      type: 'styleSet',
      styles: {
        'launcher.card': {
          bgColor: '${constant.colors.card}',
          borderColor: '${constant.colors.border}',
          borderWidth: '1dp',
          radius: '${constant.radius.card}',
          padding: '16dp',
        },
        'launcher.pill': {
          bgColor: '${constant.colors.sunken}',
          borderWidth: '0dp',
          radius: '${constant.radius.pill}',
          paddingTop: '4dp',
          paddingBottom: '4dp',
          paddingLeft: '10dp',
          paddingRight: '10dp',
        },
      },
    },

    // 1. Minimalist card_battery (3-tier OK / WARN / LOW with proportional charge bar)
    'templates/card_battery.json': {
      type: 'viewTemplate',
      id: 'card_battery',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        style: { borderColor: '${constant.colors.emeraldBorder}' },
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'stretch',
          gap: '12dp',
        },
        placement: { mode: 'flow', width: '280dp', height: '250dp' },
        children: [
          {
            type: 'container',
            id: 'header_row',
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '10dp',
            },
            placement: { mode: 'flow', width: 'match', height: '42dp' },
            style: { borderWidth: '0dp', padding: '0dp' },
            children: [
              {
                type: 'container',
                id: 'icon_badge',
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'center',
                  crossAlign: 'center',
                  gap: '1dp',
                },
                placement: { mode: 'flow', width: '40dp', height: '40dp' },
                style: {
                  bgColor: '${constant.colors.emeraldSoft}',
                  radius: '999dp',
                  borderWidth: '0dp',
                  padding: '0dp',
                },
                children: [
                  {
                    type: 'container',
                    id: 'bat_shell',
                    style: {
                      borderColor: '${constant.colors.emerald}',
                      borderWidth: '2dp',
                      radius: '3dp',
                      padding: '2dp',
                    },
                    layout: {
                      type: 'flex',
                      flexFlow: 'row',
                      mainAlign: 'start',
                      crossAlign: 'center',
                    },
                    placement: { mode: 'flow', width: '18dp', height: '11dp' },
                    children: [
                      {
                        type: 'container',
                        id: 'bat_core',
                        style: {
                          bgColor: '${constant.colors.emerald}',
                          radius: '1dp',
                          borderWidth: '0dp',
                        },
                        placement: { mode: 'flow', width: '10dp', height: '5dp' },
                      },
                    ],
                  },
                  {
                    type: 'container',
                    id: 'bat_cap',
                    style: {
                      bgColor: '${constant.colors.emerald}',
                      radius: '1dp',
                      borderWidth: '0dp',
                    },
                    placement: { mode: 'flow', width: '2dp', height: '5dp' },
                  },
                ],
              },
              {
                type: 'container',
                id: 'title_col',
                layout: {
                  type: 'flex',
                  flexFlow: 'column',
                  mainAlign: 'center',
                  crossAlign: 'start',
                  gap: '2dp',
                },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap', flexGrow: 1 },
                style: { borderWidth: '0dp', padding: '0dp' },
                children: [
                  {
                    type: 'label',
                    id: 'title',
                    labelProps: { text: 'Wall Panel' },
                    style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'subtitle',
                    labelProps: { text: 'Healthy • 4.18V' },
                    style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'container',
                id: 'state_pill',
                styleRefs: ['launcher.pill'],
                style: {
                  bgColor: '${constant.colors.emeraldSoft}',
                  borderColor: '${constant.colors.emeraldBorder}',
                  borderWidth: '1dp',
                },
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'center',
                  crossAlign: 'center',
                },
                placement: { mode: 'flow', width: 'wrap', height: '26dp' },
                children: [
                  {
                    type: 'label',
                    id: 'state_pill_label',
                    labelProps: { text: 'OK' },
                    style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
            ],
          },
          {
            type: 'container',
            id: 'value_row',
            layout: { type: 'flex', flexFlow: 'row', mainAlign: 'spaceBetween', crossAlign: 'end' },
            placement: { mode: 'flow', width: 'match', height: 'wrap' },
            style: { borderWidth: '0dp', padding: '0dp' },
            children: [
              {
                type: 'label',
                id: 'level_text',
                labelProps: { text: '88%' },
                style: { fontSize: 28, textColor: '${constant.colors.textPrimary}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
              {
                type: 'label',
                id: 'charger_text',
                labelProps: { text: 'AC Charging' },
                style: { fontSize: 12, textColor: '${constant.colors.textSecondary}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
            ],
          },
          {
            type: 'progressBar',
            id: 'level_bar',
            rangeProps: { min: 0, max: 100, value: 88, step: 1 },
            placement: { mode: 'flow', width: 'match', height: '26dp' },
            style: {
              bgColor: '${constant.colors.emeraldSoft}',
              radius: '12dp',
              borderWidth: '0dp',
            },
            partStyles: {
              indicator: { style: { bgColor: '${constant.colors.emerald}', radius: '12dp' } },
            },
          },
        ],
      },
    },

    // 2. Minimalist card_light (Amber Light Bento Control Card with vector bulb + power icon)
    'templates/card_light.json': {
      type: 'viewTemplate',
      id: 'card_light',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        style: { borderColor: '${constant.colors.amberBorder}' },
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'stretch',
          gap: '10dp',
        },
        placement: { mode: 'flow', width: '288dp', height: '234dp' },
        children: [
          {
            type: 'container',
            id: 'header_row',
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '10dp',
            },
            placement: { mode: 'flow', width: 'match', height: '42dp' },
            style: { borderWidth: '0dp', padding: '0dp' },
            children: [
              {
                type: 'container',
                id: 'icon_badge',
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'center',
                  crossAlign: 'center',
                },
                placement: { mode: 'flow', width: '40dp', height: '40dp' },
                style: {
                  bgColor: '${constant.colors.amberSoft}',
                  radius: '999dp',
                  borderWidth: '0dp',
                  padding: '0dp',
                },
                children: [
                  makeVectorIcon('light_ico', 20, ICON_STROKES.bulb20('${constant.colors.amber}')),
                ],
              },
              {
                type: 'container',
                id: 'title_col',
                layout: {
                  type: 'flex',
                  flexFlow: 'column',
                  mainAlign: 'center',
                  crossAlign: 'start',
                  gap: '2dp',
                },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap', flexGrow: 1 },
                style: { borderWidth: '0dp', padding: '0dp' },
                children: [
                  {
                    type: 'label',
                    id: 'title',
                    labelProps: { text: 'Living Main' },
                    style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'subtitle',
                    labelProps: { text: 'On • 64%' },
                    style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              makePowerButton(
                'power_ring',
                '${constant.colors.amberSoft}',
                '${constant.colors.amberBorder}',
                '${constant.colors.amber}',
              ),
            ],
          },
          {
            type: 'container',
            id: 'preset_row',
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: '30dp' },
            style: { borderWidth: '0dp', padding: '0dp' },
            children: [
              makePillButton('preset_a', 'Dim', false, '${constant.colors.amber}'),
              makePillButton('preset_b', 'Cozy', true, '${constant.colors.amber}'),
              makePillButton('preset_c', 'Bright', false, '${constant.colors.amber}'),
            ],
          },
          {
            type: 'container',
            id: 'slider_block',
            layout: {
              type: 'flex',
              flexFlow: 'column',
              mainAlign: 'end',
              crossAlign: 'stretch',
              gap: '6dp',
            },
            placement: { mode: 'flow', width: 'match', height: 'wrap' },
            style: { borderWidth: '0dp', padding: '0dp' },
            children: [
              {
                type: 'container',
                id: 'value_row',
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'spaceBetween',
                  crossAlign: 'center',
                },
                placement: { mode: 'flow', width: 'match', height: 'wrap' },
                style: { borderWidth: '0dp', padding: '0dp' },
                children: [
                  {
                    type: 'label',
                    id: 'metric_label',
                    labelProps: { text: 'Brightness' },
                    style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'brightness_value',
                    labelProps: { text: '64%' },
                    style: { fontSize: 14, textColor: '${constant.colors.amberText}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'slider',
                id: 'brightness_slider',
                rangeProps: { min: 0, max: 100, value: 64, step: 1 },
                placement: { mode: 'flow', width: 'match', height: '32dp' },
                style: {
                  bgColor: '${constant.colors.amberSoft}',
                  radius: '12dp',
                  borderWidth: '0dp',
                },
                partStyles: {
                  indicator: { style: { bgColor: '${constant.colors.amber}', radius: '12dp' } },
                  knob: { style: { bgColor: '#FFFFFF', radius: '999dp', opacity: 0 } },
                },
              },
            ],
          },
        ],
      },
    },

    // 3. Minimalist card_climate (Sky Blue AC Control Card with vector snowflake + power + +/-)
    'templates/card_climate.json': {
      type: 'viewTemplate',
      id: 'card_climate',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        style: { borderColor: '${constant.colors.skyBorder}' },
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'stretch',
          gap: '8dp',
        },
        placement: { mode: 'flow', width: '288dp', height: '234dp' },
        children: [
          {
            type: 'container',
            id: 'header_row',
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '10dp',
            },
            placement: { mode: 'flow', width: 'match', height: '42dp' },
            style: { borderWidth: '0dp', padding: '0dp' },
            children: [
              {
                type: 'container',
                id: 'icon_badge',
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'center',
                  crossAlign: 'center',
                },
                placement: { mode: 'flow', width: '40dp', height: '40dp' },
                style: {
                  bgColor: '${constant.colors.skySoft}',
                  radius: '999dp',
                  borderWidth: '0dp',
                  padding: '0dp',
                },
                children: [
                  makeVectorIcon(
                    'snow_ico',
                    20,
                    ICON_STROKES.snowflake20('${constant.colors.sky}'),
                  ),
                ],
              },
              {
                type: 'container',
                id: 'title_col',
                layout: {
                  type: 'flex',
                  flexFlow: 'column',
                  mainAlign: 'center',
                  crossAlign: 'start',
                  gap: '2dp',
                },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap', flexGrow: 1 },
                style: { borderWidth: '0dp', padding: '0dp' },
                children: [
                  {
                    type: 'label',
                    id: 'title',
                    labelProps: { text: 'Living AC' },
                    style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'mode_text',
                    labelProps: { text: 'Cool • 23.4°' },
                    style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              makePowerButton(
                'ac_power_ring',
                '${constant.colors.skySoft}',
                '${constant.colors.skyBorder}',
                '${constant.colors.sky}',
              ),
            ],
          },
          {
            type: 'container',
            id: 'indoor_strip',
            style: {
              bgColor: '${constant.colors.sunken}',
              borderWidth: '0dp',
              radius: '10dp',
              paddingLeft: '12dp',
              paddingRight: '12dp',
            },
            layout: { type: 'flex', flexFlow: 'row', mainAlign: 'center', crossAlign: 'center' },
            placement: { mode: 'flow', width: 'match', height: '28dp' },
            children: [
              {
                type: 'label',
                id: 'ambient_value',
                labelProps: { text: 'Indoor 23.4° • Fan Auto' },
                style: { fontSize: 12, textColor: '${constant.colors.textSecondary}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
            ],
          },
          {
            type: 'container',
            id: 'stepper_row',
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: '46dp' },
            style: { borderWidth: '0dp', padding: '0dp' },
            children: [
              {
                type: 'button',
                id: 'btn_temp_down',
                style: {
                  bgColor: '${constant.colors.sunken}',
                  borderWidth: '0dp',
                  radius: '12dp',
                  padding: '0dp',
                },
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'center',
                  crossAlign: 'center',
                },
                placement: { mode: 'flow', width: '44dp', height: '44dp' },
                children: [
                  makeVectorIcon(
                    'minus_ico',
                    14,
                    ICON_STROKES.minus14('${constant.colors.textPrimary}'),
                  ),
                ],
              },
              {
                type: 'label',
                id: 'temp_value',
                labelProps: { text: '23.4°C' },
                style: { fontSize: 28, textColor: '${constant.colors.textPrimary}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
              {
                type: 'button',
                id: 'btn_temp_up',
                style: {
                  bgColor: '${constant.colors.sunken}',
                  borderWidth: '0dp',
                  radius: '12dp',
                  padding: '0dp',
                },
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'center',
                  crossAlign: 'center',
                },
                placement: { mode: 'flow', width: '44dp', height: '44dp' },
                children: [
                  makeVectorIcon(
                    'plus_ico',
                    14,
                    ICON_STROKES.plus14('${constant.colors.textPrimary}'),
                  ),
                ],
              },
            ],
          },
          {
            type: 'container',
            id: 'mode_row',
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: '30dp' },
            style: { borderWidth: '0dp', padding: '0dp' },
            children: [
              makePillButton('mode_cool', 'Cool', true, '${constant.colors.sky}'),
              makePillButton('mode_heat', 'Heat', false, '${constant.colors.sky}'),
              makePillButton('mode_auto', 'Auto', false, '${constant.colors.sky}'),
            ],
          },
        ],
      },
    },

    // 4. Minimalist card_sensor (Compact KPI Telemetry Card with overridable 2-stroke vector icon)
    'templates/card_sensor.json': {
      type: 'viewTemplate',
      id: 'card_sensor',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'start',
          gap: '6dp',
        },
        placement: { mode: 'flow', width: '210dp', height: '138dp' },
        children: [
          {
            type: 'container',
            id: 'header_row',
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'start',
              crossAlign: 'center',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: '34dp' },
            style: { borderWidth: '0dp', padding: '0dp' },
            children: [
              {
                type: 'container',
                id: 'icon_badge',
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'center',
                  crossAlign: 'center',
                },
                placement: { mode: 'flow', width: '34dp', height: '34dp' },
                style: {
                  bgColor: '${constant.colors.skySoft}',
                  radius: '999dp',
                  borderWidth: '0dp',
                  padding: '0dp',
                },
                children: [
                  makeVectorIcon('sensor_ico', 18, ICON_STROKES.thermo18('${constant.colors.sky}')),
                ],
              },
              {
                type: 'label',
                id: 'title',
                labelProps: { text: 'Temperature' },
                style: { fontSize: 13, textColor: '${constant.colors.textSecondary}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap', flexGrow: 1 },
              },
            ],
          },
          {
            type: 'label',
            id: 'reading_value',
            labelProps: { text: '23.4°C' },
            style: { fontSize: 24, textColor: '${constant.colors.textPrimary}' },
            placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
          },
          {
            type: 'label',
            id: 'reading_sub',
            labelProps: { text: 'Comfort • Optimal' },
            style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
            placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
          },
        ],
      },
    },

    // 5. Minimalist card_scene (Quick Scene Pill Card with overridable 2-stroke vector icon)
    'templates/card_scene.json': {
      type: 'viewTemplate',
      id: 'card_scene',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        style: {
          paddingTop: '12dp',
          paddingBottom: '12dp',
          paddingLeft: '14dp',
          paddingRight: '14dp',
        },
        layout: {
          type: 'flex',
          flexFlow: 'row',
          mainAlign: 'spaceBetween',
          crossAlign: 'center',
          gap: '10dp',
        },
        placement: { mode: 'flow', width: '280dp', height: '82dp' },
        children: [
          {
            type: 'container',
            id: 'icon_badge',
            layout: { type: 'flex', flexFlow: 'row', mainAlign: 'center', crossAlign: 'center' },
            placement: { mode: 'flow', width: '38dp', height: '38dp' },
            style: {
              bgColor: '${constant.colors.amberSoft}',
              radius: '999dp',
              borderWidth: '0dp',
              padding: '0dp',
            },
            children: [
              makeVectorIcon('scene_ico', 18, ICON_STROKES.sunrise18('${constant.colors.amber}')),
            ],
          },
          {
            type: 'container',
            id: 'title_col',
            layout: {
              type: 'flex',
              flexFlow: 'column',
              mainAlign: 'center',
              crossAlign: 'start',
              gap: '2dp',
            },
            placement: { mode: 'flow', width: 'wrap', height: 'wrap', flexGrow: 1 },
            style: { borderWidth: '0dp', padding: '0dp' },
            children: [
              {
                type: 'label',
                id: 'title',
                labelProps: { text: 'Good Morning' },
                style: { fontSize: 15, textColor: '${constant.colors.textPrimary}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
              {
                type: 'label',
                id: 'subtitle',
                labelProps: { text: 'Blinds Open • 23°C' },
                style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
            ],
          },
          {
            type: 'button',
            id: 'trigger_btn',
            style: {
              bgColor: '${constant.colors.sunken}',
              borderWidth: '0dp',
              radius: '999dp',
              paddingLeft: '14dp',
              paddingRight: '14dp',
            },
            layout: { type: 'flex', flexFlow: 'row', mainAlign: 'center', crossAlign: 'center' },
            placement: { mode: 'flow', width: 'wrap', height: '32dp' },
            children: [
              {
                type: 'label',
                id: 'trigger_btn_lbl',
                labelProps: { text: 'Activate' },
                style: { fontSize: 12, textColor: '${constant.colors.textPrimary}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
            ],
          },
        ],
      },
    },

    // Screen 1: Home Overview (Lumina Light 1024x600 3x2 Bento Dashboard)
    'screens/smart_home_dashboard.json': {
      type: 'viewScreen',
      id: 'smart_home_dashboard',
      style: { bgColor: '${constant.colors.bg}', padding: '0dp' },
      layout: {
        type: 'flex',
        flexFlow: 'row',
        mainAlign: 'start',
        crossAlign: 'stretch',
        gap: '0dp',
      },
      placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
      children: [
        makeRail('home', 'home'),
        {
          type: 'container',
          id: 'rail_divider',
          style: { bgColor: '${constant.colors.border}', borderWidth: '0dp', padding: '0dp' },
          placement: { mode: 'flow', width: '1dp', height: 'match' },
        },
        {
          type: 'container',
          id: 'main_content',
          style: {
            borderWidth: '0dp',
            paddingTop: '16dp',
            paddingBottom: '18dp',
            paddingLeft: '20dp',
            paddingRight: '20dp',
          },
          layout: {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'start',
            crossAlign: 'stretch',
            gap: '12dp',
          },
          placement: { mode: 'flow', width: 'wrap', height: 'match', flexGrow: 1 },
          children: [
            // Top Header Row — preserves direct children `home_greeting` & `btn_open_cards` for E2E contract
            {
              type: 'container',
              id: 'top_status_bar',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'start',
                crossAlign: 'center',
                gap: '10dp',
              },
              placement: { mode: 'flow', width: 'match', height: '42dp' },
              children: [
                {
                  type: 'label',
                  id: 'home_greeting',
                  labelProps: { text: 'Home Overview' },
                  style: { fontSize: 22, textColor: '${constant.colors.textPrimary}' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'container',
                  id: 'header_spacer',
                  style: { borderWidth: '0dp', padding: '0dp' },
                  placement: { mode: 'flow', width: 'wrap', height: '1dp', flexGrow: 1 },
                },
                {
                  type: 'container',
                  id: 'weather_pill',
                  style: {
                    bgColor: '${constant.colors.card}',
                    borderColor: '${constant.colors.border}',
                    borderWidth: '1dp',
                    radius: '999dp',
                    paddingLeft: '12dp',
                    paddingRight: '14dp',
                  },
                  layout: {
                    type: 'flex',
                    flexFlow: 'row',
                    mainAlign: 'center',
                    crossAlign: 'center',
                    gap: '7dp',
                  },
                  placement: { mode: 'flow', width: 'wrap', height: '36dp' },
                  children: [
                    makeVectorIcon('sun_ico', 14, ICON_STROKES.sun14('${constant.colors.amber}')),
                    {
                      type: 'label',
                      id: 'weather_lbl',
                      labelProps: { text: '24° Sunny' },
                      style: { fontSize: 12, textColor: '${constant.colors.textPrimary}' },
                      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                    },
                  ],
                },
                {
                  type: 'container',
                  id: 'indoor_pill',
                  style: {
                    bgColor: '${constant.colors.card}',
                    borderColor: '${constant.colors.border}',
                    borderWidth: '1dp',
                    radius: '999dp',
                    paddingLeft: '12dp',
                    paddingRight: '14dp',
                  },
                  layout: {
                    type: 'flex',
                    flexFlow: 'row',
                    mainAlign: 'center',
                    crossAlign: 'center',
                    gap: '7dp',
                  },
                  placement: { mode: 'flow', width: 'wrap', height: '36dp' },
                  children: [
                    makeVectorIcon(
                      'indoor_ico',
                      14,
                      ICON_STROKES.thermo14('${constant.colors.sky}'),
                    ),
                    {
                      type: 'label',
                      id: 'indoor_lbl',
                      labelProps: { text: '23.4° • 52%' },
                      style: { fontSize: 12, textColor: '${constant.colors.textPrimary}' },
                      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                    },
                  ],
                },
                {
                  type: 'button',
                  id: 'btn_open_cards',
                  style: {
                    bgColor: '${constant.colors.navActiveSoft}',
                    borderColor: '${constant.colors.navActiveBorder}',
                    borderWidth: '1dp',
                    radius: '999dp',
                    paddingLeft: '16dp',
                    paddingRight: '14dp',
                  },
                  layout: {
                    type: 'flex',
                    flexFlow: 'row',
                    mainAlign: 'center',
                    crossAlign: 'center',
                    gap: '6dp',
                  },
                  placement: { mode: 'flow', width: '112dp', height: '36dp' },
                  events: [{ type: 'clicked', action: 'open_cards_gallery_btn' }],
                  children: [
                    {
                      type: 'label',
                      id: 'btn_open_cards_lbl',
                      labelProps: { text: 'All Cards' },
                      style: { fontSize: 12, textColor: '${constant.colors.navActive}' },
                      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                    },
                    makeVectorIcon(
                      'cards_cta_arr',
                      12,
                      ICON_STROKES.chevRight12('${constant.colors.navActive}'),
                    ),
                  ],
                },
                makeClockPill('home'),
              ],
            },
            {
              type: 'container',
              id: 'overview_subtitle_row',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'center',
              },
              placement: { mode: 'flow', width: 'match', height: '18dp' },
              children: [
                {
                  type: 'label',
                  id: 'overview_subtitle',
                  labelProps: { text: 'Smart controls • 6 of 6 active • Home Mode' },
                  style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'label',
                  id: 'overview_sync',
                  labelProps: { text: 'ESP32-P4 • Matter Local' },
                  style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
              ],
            },
            // Bento Row 1: Living Main (Amber) | Living AC (Sky) | Living Blind (Indigo)
            {
              type: 'container',
              id: 'row_primary_cards',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '234dp' },
              children: [
                {
                  type: 'templateRef',
                  id: 'slot_light_living',
                  templateId: 'card_light',
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'slot_climate_main',
                  templateId: 'card_climate',
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                },
                // Living Blind (Indigo Bento Card with vector slats & Down/Stop/Up icons)
                {
                  type: 'container',
                  id: 'slot_blind_living',
                  styleRefs: ['launcher.card'],
                  style: { borderColor: '${constant.colors.indigoBorder}' },
                  layout: {
                    type: 'flex',
                    flexFlow: 'column',
                    mainAlign: 'spaceBetween',
                    crossAlign: 'stretch',
                    gap: '10dp',
                  },
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                  children: [
                    {
                      type: 'container',
                      id: 'blind_hdr',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                        gap: '10dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: '42dp' },
                      children: [
                        {
                          type: 'container',
                          id: 'blind_badge',
                          style: {
                            bgColor: '${constant.colors.indigoSoft}',
                            radius: '999dp',
                            borderWidth: '0dp',
                            padding: '0dp',
                          },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                          },
                          placement: { mode: 'flow', width: '40dp', height: '40dp' },
                          children: [
                            makeVectorIcon(
                              'blind_ico',
                              20,
                              ICON_STROKES.blinds20('${constant.colors.indigo}'),
                            ),
                          ],
                        },
                        {
                          type: 'container',
                          id: 'blind_title_col',
                          style: { borderWidth: '0dp', padding: '0dp' },
                          layout: {
                            type: 'flex',
                            flexFlow: 'column',
                            mainAlign: 'center',
                            crossAlign: 'start',
                            gap: '2dp',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: 'wrap', flexGrow: 1 },
                          children: [
                            {
                              type: 'label',
                              id: 'blind_title',
                              labelProps: { text: 'Living Blind' },
                              style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                            {
                              type: 'label',
                              id: 'blind_sub',
                              labelProps: { text: 'Open • 65%' },
                              style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                        {
                          type: 'container',
                          id: 'blind_pct_pill',
                          styleRefs: ['launcher.pill'],
                          style: { bgColor: '${constant.colors.indigoSoft}' },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: '26dp' },
                          children: [
                            {
                              type: 'label',
                              id: 'blind_pct_lbl',
                              labelProps: { text: '65%' },
                              style: { fontSize: 12, textColor: '${constant.colors.indigo}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                      ],
                    },
                    {
                      type: 'container',
                      id: 'blind_presets',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                        gap: '8dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: '30dp' },
                      children: [
                        makePillButton('blind_p25', '25%', false, '${constant.colors.indigo}'),
                        makePillButton('blind_p50', '50%', true, '${constant.colors.indigo}'),
                        makePillButton('blind_p100', '100%', false, '${constant.colors.indigo}'),
                      ],
                    },
                    {
                      type: 'progressBar',
                      id: 'blind_bar',
                      rangeProps: { min: 0, max: 100, value: 65, step: 1 },
                      placement: { mode: 'flow', width: 'match', height: '14dp' },
                      style: {
                        bgColor: '${constant.colors.indigoSoft}',
                        radius: '7dp',
                        borderWidth: '0dp',
                      },
                      partStyles: {
                        indicator: {
                          style: { bgColor: '${constant.colors.indigo}', radius: '7dp' },
                        },
                      },
                    },
                    {
                      type: 'container',
                      id: 'blind_actions',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                        gap: '8dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: '36dp' },
                      children: [
                        {
                          type: 'button',
                          id: 'blind_down',
                          style: {
                            bgColor: '${constant.colors.sunken}',
                            borderWidth: '0dp',
                            radius: '12dp',
                            padding: '0dp',
                          },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                            gap: '4dp',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: '36dp', flexGrow: 1 },
                          children: [
                            makeVectorIcon(
                              'blind_dn_ico',
                              14,
                              ICON_STROKES.chevDown14('${constant.colors.textPrimary}'),
                            ),
                            {
                              type: 'label',
                              id: 'blind_down_lbl',
                              labelProps: { text: 'Down' },
                              style: { fontSize: 12, textColor: '${constant.colors.textPrimary}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                        {
                          type: 'button',
                          id: 'blind_stop',
                          style: {
                            bgColor: '${constant.colors.indigoSoft}',
                            borderWidth: '0dp',
                            radius: '12dp',
                            padding: '0dp',
                          },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                            gap: '4dp',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: '36dp', flexGrow: 1 },
                          children: [
                            makeVectorIcon(
                              'blind_st_ico',
                              14,
                              ICON_STROKES.stopBars14('${constant.colors.indigo}'),
                            ),
                            {
                              type: 'label',
                              id: 'blind_stop_lbl',
                              labelProps: { text: 'Stop' },
                              style: { fontSize: 12, textColor: '${constant.colors.indigo}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                        {
                          type: 'button',
                          id: 'blind_up',
                          style: {
                            bgColor: '${constant.colors.sunken}',
                            borderWidth: '0dp',
                            radius: '12dp',
                            padding: '0dp',
                          },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                            gap: '4dp',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: '36dp', flexGrow: 1 },
                          children: [
                            makeVectorIcon(
                              'blind_up_ico',
                              14,
                              ICON_STROKES.chevUp14('${constant.colors.textPrimary}'),
                            ),
                            {
                              type: 'label',
                              id: 'blind_up_lbl',
                              labelProps: { text: 'Up' },
                              style: { fontSize: 12, textColor: '${constant.colors.textPrimary}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            // Bento Row 2: All Lights (Emerald) | Bedroom Fan (Teal, dedicated 3-blade fan icon) | Living Speaker (Rose)
            {
              type: 'container',
              id: 'row_secondary_cards',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '234dp' },
              children: [
                // All Lights (Emerald Bento Card with vector sun rays icon)
                {
                  type: 'container',
                  id: 'slot_all_lights',
                  styleRefs: ['launcher.card'],
                  style: { borderColor: '${constant.colors.emeraldBorder}' },
                  layout: {
                    type: 'flex',
                    flexFlow: 'column',
                    mainAlign: 'spaceBetween',
                    crossAlign: 'stretch',
                    gap: '10dp',
                  },
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                  children: [
                    {
                      type: 'container',
                      id: 'all_hdr',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                        gap: '10dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: '42dp' },
                      children: [
                        {
                          type: 'container',
                          id: 'all_badge',
                          style: {
                            bgColor: '${constant.colors.emeraldSoft}',
                            radius: '999dp',
                            borderWidth: '0dp',
                            padding: '0dp',
                          },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                          },
                          placement: { mode: 'flow', width: '40dp', height: '40dp' },
                          children: [
                            makeVectorIcon(
                              'all_sun_ico',
                              20,
                              ICON_STROKES.sun20('${constant.colors.emerald}'),
                            ),
                          ],
                        },
                        {
                          type: 'container',
                          id: 'all_title_col',
                          style: { borderWidth: '0dp', padding: '0dp' },
                          layout: {
                            type: 'flex',
                            flexFlow: 'column',
                            mainAlign: 'center',
                            crossAlign: 'start',
                            gap: '2dp',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: 'wrap', flexGrow: 1 },
                          children: [
                            {
                              type: 'label',
                              id: 'all_title',
                              labelProps: { text: 'All Lights' },
                              style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                            {
                              type: 'label',
                              id: 'all_sub',
                              labelProps: { text: 'All Circuits On' },
                              style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                        {
                          type: 'container',
                          id: 'all_cnt_pill',
                          styleRefs: ['launcher.pill'],
                          style: { bgColor: '${constant.colors.emeraldSoft}' },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: '26dp' },
                          children: [
                            {
                              type: 'label',
                              id: 'all_cnt_lbl',
                              labelProps: { text: '3 / 3' },
                              style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                      ],
                    },
                    {
                      type: 'container',
                      id: 'rooms_pill_row',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                        gap: '8dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: '34dp' },
                      children: ['Living', 'Bed', 'Hall'].map((room) => ({
                        type: 'container',
                        id: `room_chip_${room.toLowerCase()}`,
                        style: {
                          bgColor: '${constant.colors.sunkenSoft}',
                          borderColor: '${constant.colors.border}',
                          borderWidth: '1dp',
                          radius: '10dp',
                          paddingLeft: '8dp',
                          paddingRight: '8dp',
                        },
                        layout: {
                          type: 'flex',
                          flexFlow: 'row',
                          mainAlign: 'center',
                          crossAlign: 'center',
                          gap: '5dp',
                        },
                        placement: { mode: 'flow', width: 'wrap', height: '34dp', flexGrow: 1 },
                        children: [
                          {
                            type: 'container',
                            id: `room_dot_${room.toLowerCase()}`,
                            style: {
                              bgColor: '${constant.colors.emerald}',
                              radius: '999dp',
                              borderWidth: '0dp',
                            },
                            placement: { mode: 'flow', width: '6dp', height: '6dp' },
                          },
                          {
                            type: 'label',
                            id: `room_lbl_${room.toLowerCase()}`,
                            labelProps: { text: room },
                            style: { fontSize: 12, textColor: '${constant.colors.textPrimary}' },
                            placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                          },
                        ],
                      })),
                    },
                    {
                      type: 'container',
                      id: 'master_switch_bar',
                      style: {
                        bgColor: '${constant.colors.sunken}',
                        borderWidth: '0dp',
                        radius: '14dp',
                        paddingLeft: '14dp',
                        paddingRight: '14dp',
                      },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                      },
                      placement: { mode: 'flow', width: 'match', height: '52dp' },
                      children: [
                        {
                          type: 'label',
                          id: 'master_power_lbl',
                          labelProps: { text: 'Master Power' },
                          style: { fontSize: 14, textColor: '${constant.colors.textPrimary}' },
                          placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                        },
                        {
                          type: 'switch',
                          id: 'master_power_sw',
                          toggleProps: { checked: true },
                          placement: { mode: 'flow', width: '52dp', height: '28dp' },
                          style: { bgColor: '#CBD5E1', radius: '999dp' },
                          partStyles: {
                            indicator: {
                              style: { radius: '999dp' },
                              stateStyles: {
                                checked: { bgColor: '${constant.colors.emerald}', radius: '999dp' },
                              },
                            },
                            knob: { style: { bgColor: '#FFFFFF', radius: '999dp' } },
                          },
                        },
                      ],
                    },
                  ],
                },

                // Bedroom Fan (Teal Bento Card with dedicated 3-blade Fan vector icon & power icon)
                {
                  type: 'container',
                  id: 'slot_fan_bedroom',
                  styleRefs: ['launcher.card'],
                  style: { borderColor: '${constant.colors.tealBorder}' },
                  layout: {
                    type: 'flex',
                    flexFlow: 'column',
                    mainAlign: 'spaceBetween',
                    crossAlign: 'stretch',
                    gap: '10dp',
                  },
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                  children: [
                    {
                      type: 'container',
                      id: 'fan_hdr',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                        gap: '10dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: '42dp' },
                      children: [
                        {
                          type: 'container',
                          id: 'fan_badge',
                          style: {
                            bgColor: '${constant.colors.tealSoft}',
                            radius: '999dp',
                            borderWidth: '0dp',
                            padding: '0dp',
                          },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                          },
                          placement: { mode: 'flow', width: '40dp', height: '40dp' },
                          children: [
                            makeVectorIcon(
                              'fan_ico',
                              20,
                              ICON_STROKES.fan20('${constant.colors.teal}'),
                            ),
                          ],
                        },
                        {
                          type: 'container',
                          id: 'fan_title_col',
                          style: { borderWidth: '0dp', padding: '0dp' },
                          layout: {
                            type: 'flex',
                            flexFlow: 'column',
                            mainAlign: 'center',
                            crossAlign: 'start',
                            gap: '2dp',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: 'wrap', flexGrow: 1 },
                          children: [
                            {
                              type: 'label',
                              id: 'fan_title',
                              labelProps: { text: 'Bedroom Fan' },
                              style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                            {
                              type: 'label',
                              id: 'fan_sub',
                              labelProps: { text: 'On • 40%' },
                              style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                        makePowerButton(
                          'fan_power_ring',
                          '${constant.colors.tealSoft}',
                          '${constant.colors.tealBorder}',
                          '${constant.colors.teal}',
                        ),
                      ],
                    },
                    {
                      type: 'container',
                      id: 'fan_presets',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                        gap: '8dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: '30dp' },
                      children: [
                        makePillButton('fan_low', 'Low', true, '${constant.colors.teal}'),
                        makePillButton('fan_mid', 'Mid', false, '${constant.colors.teal}'),
                        makePillButton('fan_high', 'High', false, '${constant.colors.teal}'),
                      ],
                    },
                    {
                      type: 'container',
                      id: 'fan_slider_block',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'column',
                        mainAlign: 'end',
                        crossAlign: 'stretch',
                        gap: '6dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: 'wrap' },
                      children: [
                        {
                          type: 'container',
                          id: 'fan_val_row',
                          style: { borderWidth: '0dp', padding: '0dp' },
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
                              id: 'fan_metric',
                              labelProps: { text: 'Fan Speed' },
                              style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                            {
                              type: 'label',
                              id: 'fan_val',
                              labelProps: { text: '40%' },
                              style: { fontSize: 14, textColor: '${constant.colors.teal}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                        {
                          type: 'slider',
                          id: 'fan_slider',
                          rangeProps: { min: 0, max: 100, value: 40, step: 1 },
                          placement: { mode: 'flow', width: 'match', height: '32dp' },
                          style: {
                            bgColor: '${constant.colors.tealSoft}',
                            radius: '12dp',
                            borderWidth: '0dp',
                          },
                          partStyles: {
                            indicator: {
                              style: { bgColor: '${constant.colors.teal}', radius: '12dp' },
                            },
                            knob: { style: { bgColor: '#FFFFFF', radius: '999dp', opacity: 0 } },
                          },
                        },
                      ],
                    },
                  ],
                },

                // Living Speaker (reusable card_media_player template)
                {
                  type: 'templateRef',
                  id: 'slot_media_speaker',
                  templateId: 'card_media_player',
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                },
              ],
            },
          ],
        },
      ],
    },

    // Screen 2: Rooms, Energy, Weather & Family Hub (Prewarmed static screen)
    'screens/rooms_hub.json': {
      type: 'viewScreen',
      id: 'rooms_hub',
      style: { bgColor: '${constant.colors.bg}', padding: '0dp' },
      layout: {
        type: 'flex',
        flexFlow: 'row',
        mainAlign: 'start',
        crossAlign: 'stretch',
        gap: '0dp',
      },
      placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
      children: [
        makeRail('rooms', 'rooms'),
        {
          type: 'container',
          id: 'rooms_rail_divider',
          style: { bgColor: '${constant.colors.border}', borderWidth: '0dp', padding: '0dp' },
          placement: { mode: 'flow', width: '1dp', height: 'match' },
        },
        {
          type: 'container',
          id: 'rooms_content',
          style: {
            borderWidth: '0dp',
            paddingTop: '16dp',
            paddingBottom: '18dp',
            paddingLeft: '20dp',
            paddingRight: '20dp',
          },
          layout: {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'start',
            crossAlign: 'stretch',
            gap: '14dp',
          },
          placement: { mode: 'flow', width: 'wrap', height: 'match', flexGrow: 1 },
          children: [
            {
              type: 'container',
              id: 'rooms_header',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'start',
                crossAlign: 'center',
                gap: '10dp',
              },
              placement: { mode: 'flow', width: 'match', height: '42dp' },
              children: [
                {
                  type: 'label',
                  id: 'rooms_title',
                  labelProps: { text: 'Rooms & Home Insights' },
                  style: { fontSize: 22, textColor: '${constant.colors.textPrimary}' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'container',
                  id: 'rooms_spacer',
                  style: { borderWidth: '0dp', padding: '0dp' },
                  placement: { mode: 'flow', width: 'wrap', height: '1dp', flexGrow: 1 },
                },
                {
                  type: 'container',
                  id: 'rooms_status_pill',
                  style: {
                    bgColor: '${constant.colors.emeraldSoft}',
                    borderColor: '${constant.colors.emeraldBorder}',
                    borderWidth: '1dp',
                    radius: '999dp',
                    paddingLeft: '12dp',
                    paddingRight: '14dp',
                  },
                  layout: {
                    type: 'flex',
                    flexFlow: 'row',
                    mainAlign: 'center',
                    crossAlign: 'center',
                    gap: '6dp',
                  },
                  placement: { mode: 'flow', width: 'wrap', height: '36dp' },
                  children: [
                    {
                      type: 'container',
                      id: 'rooms_status_dot',
                      style: {
                        bgColor: '${constant.colors.emerald}',
                        radius: '999dp',
                        borderWidth: '0dp',
                      },
                      placement: { mode: 'flow', width: '8dp', height: '8dp' },
                    },
                    {
                      type: 'label',
                      id: 'rooms_status_lbl',
                      labelProps: { text: 'Solar +1.2 kW • 2 Home' },
                      style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                    },
                  ],
                },
                makeClockPill('rooms'),
              ],
            },
            // Row 1: Living Room (card_room) + Master Bedroom (card_room) + Weather Forecast (card_weather_forecast)
            {
              type: 'container',
              id: 'rooms_row_top',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '240dp' },
              children: [
                {
                  type: 'templateRef',
                  id: 'room_living_card',
                  templateId: 'card_room',
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'room_bedroom_card',
                  templateId: 'card_room',
                  overrides: {
                    '': { style: { borderColor: '${constant.colors.indigoBorder}' } },
                    'header_row/title': { labelProps: { text: 'Master Bedroom' } },
                    'header_row/subtitle': { labelProps: { text: '22.8°C • 48% RH • 2 On' } },
                  },
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'rooms_weather_card',
                  templateId: 'card_weather_forecast',
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                },
              ],
            },
            // Row 2: Home Energy (card_energy) + Family Presence column (2x stacked card_person)
            {
              type: 'container',
              id: 'rooms_row_bottom',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '240dp', flexGrow: 1 },
              children: [
                {
                  type: 'templateRef',
                  id: 'rooms_energy_card',
                  templateId: 'card_energy',
                  overrides: { '': { placement: { width: '500dp', height: 'match' } } },
                  placement: { mode: 'flow', width: '500dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'container',
                  id: 'rooms_family_col',
                  style: { borderWidth: '0dp', padding: '0dp' },
                  layout: {
                    type: 'flex',
                    flexFlow: 'column',
                    mainAlign: 'spaceBetween',
                    crossAlign: 'stretch',
                    gap: '12dp',
                  },
                  placement: { mode: 'flow', width: '360dp', height: 'match' },
                  children: [
                    {
                      type: 'templateRef',
                      id: 'person_alex_card',
                      templateId: 'card_person',
                      overrides: { '': { placement: { width: 'match', height: '114dp' } } },
                      placement: { mode: 'flow', width: 'match', height: '114dp', flexGrow: 1 },
                    },
                    {
                      type: 'templateRef',
                      id: 'person_maya_card',
                      templateId: 'card_person',
                      overrides: {
                        '': {
                          style: { borderColor: '${constant.colors.skyBorder}' },
                          placement: { width: 'match', height: '114dp' },
                        },
                        icon_badge: { style: { bgColor: '${constant.colors.skySoft}' } },
                        'title_col/name': { labelProps: { text: 'Maya' } },
                        'title_col/meta': { labelProps: { text: 'Office • ETA 18 min' } },
                        presence_pill: { style: { bgColor: '${constant.colors.skySoft}' } },
                        'presence_pill/presence_lbl': {
                          labelProps: { text: 'Away' },
                          style: { textColor: '${constant.colors.sky}' },
                        },
                      },
                      placement: { mode: 'flow', width: 'match', height: '114dp', flexGrow: 1 },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },

    // Screen 3: Climate & Air Purifier Hub (Prewarmed static screen)
    'screens/climate_air_hub.json': {
      type: 'viewScreen',
      id: 'climate_air_hub',
      style: { bgColor: '${constant.colors.bg}', padding: '0dp' },
      layout: {
        type: 'flex',
        flexFlow: 'row',
        mainAlign: 'start',
        crossAlign: 'stretch',
        gap: '0dp',
      },
      placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
      children: [
        makeRail('clim', 'climate'),
        {
          type: 'container',
          id: 'clim_rail_divider',
          style: { bgColor: '${constant.colors.border}', borderWidth: '0dp', padding: '0dp' },
          placement: { mode: 'flow', width: '1dp', height: 'match' },
        },
        {
          type: 'container',
          id: 'clim_content',
          style: {
            borderWidth: '0dp',
            paddingTop: '16dp',
            paddingBottom: '18dp',
            paddingLeft: '20dp',
            paddingRight: '20dp',
          },
          layout: {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'start',
            crossAlign: 'stretch',
            gap: '14dp',
          },
          placement: { mode: 'flow', width: 'wrap', height: 'match', flexGrow: 1 },
          children: [
            {
              type: 'container',
              id: 'clim_header',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'start',
                crossAlign: 'center',
                gap: '10dp',
              },
              placement: { mode: 'flow', width: 'match', height: '42dp' },
              children: [
                {
                  type: 'label',
                  id: 'clim_title',
                  labelProps: { text: 'Climate & Air Quality' },
                  style: { fontSize: 22, textColor: '${constant.colors.textPrimary}' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'container',
                  id: 'clim_spacer',
                  style: { borderWidth: '0dp', padding: '0dp' },
                  placement: { mode: 'flow', width: 'wrap', height: '1dp', flexGrow: 1 },
                },
                {
                  type: 'container',
                  id: 'clim_eco_pill',
                  style: {
                    bgColor: '${constant.colors.emeraldSoft}',
                    borderColor: '${constant.colors.emeraldBorder}',
                    borderWidth: '1dp',
                    radius: '999dp',
                    paddingLeft: '12dp',
                    paddingRight: '14dp',
                  },
                  layout: {
                    type: 'flex',
                    flexFlow: 'row',
                    mainAlign: 'center',
                    crossAlign: 'center',
                    gap: '6dp',
                  },
                  placement: { mode: 'flow', width: 'wrap', height: '36dp' },
                  children: [
                    {
                      type: 'container',
                      id: 'clim_eco_dot',
                      style: {
                        bgColor: '${constant.colors.emerald}',
                        radius: '999dp',
                        borderWidth: '0dp',
                      },
                      placement: { mode: 'flow', width: '8dp', height: '8dp' },
                    },
                    {
                      type: 'label',
                      id: 'clim_eco_lbl',
                      labelProps: { text: 'Whole Home • Eco Comfort' },
                      style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                    },
                  ],
                },
                makeClockPill('clim'),
              ],
            },
            // Row 1: Central Thermostat Pro + Air Purifier Pro
            {
              type: 'container',
              id: 'clim_row_top',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '246dp' },
              children: [
                {
                  type: 'templateRef',
                  id: 'clim_thermostat_card',
                  templateId: 'card_thermostat_pro',
                  overrides: { '': { placement: { width: '440dp', height: 'match' } } },
                  placement: { mode: 'flow', width: '440dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'clim_purifier_card',
                  templateId: 'card_air_purifier',
                  overrides: { '': { placement: { width: '440dp', height: 'match' } } },
                  placement: { mode: 'flow', width: '440dp', height: 'match', flexGrow: 1 },
                },
              ],
            },
            // Row 2: Living AC + Weather Forecast
            {
              type: 'container',
              id: 'clim_row_bottom',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '234dp', flexGrow: 1 },
              children: [
                {
                  type: 'templateRef',
                  id: 'clim_living_ac',
                  templateId: 'card_climate',
                  overrides: { '': { placement: { width: '440dp', height: 'match' } } },
                  placement: { mode: 'flow', width: '440dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'clim_weather_card',
                  templateId: 'card_weather_forecast',
                  overrides: { '': { placement: { width: '440dp', height: 'match' } } },
                  placement: { mode: 'flow', width: '440dp', height: 'match', flexGrow: 1 },
                },
              ],
            },
          ],
        },
      ],
    },

    // Screen 4: Smart Doorbell & Home Security (Prewarmed static screen)
    'screens/security_doorbell.json': {
      type: 'viewScreen',
      id: 'security_doorbell',
      style: { bgColor: '${constant.colors.bg}', padding: '0dp' },
      layout: {
        type: 'flex',
        flexFlow: 'row',
        mainAlign: 'start',
        crossAlign: 'stretch',
        gap: '0dp',
      },
      placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
      children: [
        makeRail('sec', 'security'),
        {
          type: 'container',
          id: 'sec_rail_divider',
          style: { bgColor: '${constant.colors.border}', borderWidth: '0dp', padding: '0dp' },
          placement: { mode: 'flow', width: '1dp', height: 'match' },
        },
        {
          type: 'container',
          id: 'sec_content',
          style: {
            borderWidth: '0dp',
            paddingTop: '16dp',
            paddingBottom: '18dp',
            paddingLeft: '20dp',
            paddingRight: '20dp',
          },
          layout: {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'start',
            crossAlign: 'stretch',
            gap: '14dp',
          },
          placement: { mode: 'flow', width: 'wrap', height: 'match', flexGrow: 1 },
          children: [
            {
              type: 'container',
              id: 'sec_header',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'start',
                crossAlign: 'center',
                gap: '10dp',
              },
              placement: { mode: 'flow', width: 'match', height: '42dp' },
              children: [
                {
                  type: 'label',
                  id: 'sec_title',
                  labelProps: { text: 'Doorbell & Home Security' },
                  style: { fontSize: 22, textColor: '${constant.colors.textPrimary}' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'container',
                  id: 'sec_spacer',
                  style: { borderWidth: '0dp', padding: '0dp' },
                  placement: { mode: 'flow', width: 'wrap', height: '1dp', flexGrow: 1 },
                },
                {
                  type: 'container',
                  id: 'sec_pill',
                  style: {
                    bgColor: '${constant.colors.emeraldSoft}',
                    borderColor: '${constant.colors.emeraldBorder}',
                    borderWidth: '1dp',
                    radius: '999dp',
                    paddingLeft: '12dp',
                    paddingRight: '14dp',
                  },
                  layout: {
                    type: 'flex',
                    flexFlow: 'row',
                    mainAlign: 'center',
                    crossAlign: 'center',
                    gap: '6dp',
                  },
                  placement: { mode: 'flow', width: 'wrap', height: '36dp' },
                  children: [
                    {
                      type: 'container',
                      id: 'sec_dot',
                      style: {
                        bgColor: '${constant.colors.emerald}',
                        radius: '999dp',
                        borderWidth: '0dp',
                      },
                      placement: { mode: 'flow', width: '8dp', height: '8dp' },
                    },
                    {
                      type: 'label',
                      id: 'sec_pill_lbl',
                      labelProps: { text: 'Armed Home • 4 Zones OK' },
                      style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                    },
                  ],
                },
                makeClockPill('sec'),
              ],
            },
            // Row 1: Front Doorbell (card_doorbell) + Front Door Lock (card_lock)
            {
              type: 'container',
              id: 'sec_row_top',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '254dp' },
              children: [
                {
                  type: 'templateRef',
                  id: 'sec_doorbell_card',
                  templateId: 'card_doorbell',
                  overrides: { '': { placement: { width: '530dp', height: 'match' } } },
                  placement: { mode: 'flow', width: '530dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'sec_lock_card',
                  templateId: 'card_lock',
                  overrides: { '': { placement: { width: '350dp', height: 'match' } } },
                  placement: { mode: 'flow', width: '350dp', height: 'match', flexGrow: 1 },
                },
              ],
            },
            // Row 2: Home Alarm Panel (card_alarm) + Doorbell Battery (card_battery)
            {
              type: 'container',
              id: 'sec_row_bottom',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '226dp', flexGrow: 1 },
              children: [
                {
                  type: 'templateRef',
                  id: 'sec_alarm_card',
                  templateId: 'card_alarm',
                  overrides: { '': { placement: { width: '530dp', height: 'match' } } },
                  placement: { mode: 'flow', width: '530dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'sec_doorbell_battery',
                  templateId: 'card_battery',
                  overrides: {
                    '': { placement: { width: '350dp', height: 'match' } },
                    'header_row/title_col/title': { labelProps: { text: 'Doorbell Battery' } },
                    'header_row/title_col/subtitle': {
                      labelProps: { text: 'Front Porch • 45 days left' },
                    },
                    'value_row/level_text': { labelProps: { text: '91%' } },
                    'value_row/charger_text': { labelProps: { text: 'Solar Trickle • 4.14V' } },
                    level_bar: { rangeProps: { value: 91 } },
                  },
                  placement: { mode: 'flow', width: '350dp', height: 'match', flexGrow: 1 },
                },
              ],
            },
          ],
        },
      ],
    },

    // Screen 5: Smart Appliances & Media Hub (Prewarmed static screen)
    'screens/appliances_media.json': {
      type: 'viewScreen',
      id: 'appliances_media',
      style: { bgColor: '${constant.colors.bg}', padding: '0dp' },
      layout: {
        type: 'flex',
        flexFlow: 'row',
        mainAlign: 'start',
        crossAlign: 'stretch',
        gap: '0dp',
      },
      placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
      children: [
        makeRail('dev', 'appliances'),
        {
          type: 'container',
          id: 'dev_rail_divider',
          style: { bgColor: '${constant.colors.border}', borderWidth: '0dp', padding: '0dp' },
          placement: { mode: 'flow', width: '1dp', height: 'match' },
        },
        {
          type: 'container',
          id: 'dev_content',
          style: {
            borderWidth: '0dp',
            paddingTop: '16dp',
            paddingBottom: '18dp',
            paddingLeft: '20dp',
            paddingRight: '20dp',
          },
          layout: {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'start',
            crossAlign: 'stretch',
            gap: '14dp',
          },
          placement: { mode: 'flow', width: 'wrap', height: 'match', flexGrow: 1 },
          children: [
            {
              type: 'container',
              id: 'dev_header',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'start',
                crossAlign: 'center',
                gap: '10dp',
              },
              placement: { mode: 'flow', width: 'match', height: '42dp' },
              children: [
                {
                  type: 'label',
                  id: 'dev_title',
                  labelProps: { text: 'Smart Appliances & Media' },
                  style: { fontSize: 22, textColor: '${constant.colors.textPrimary}' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'container',
                  id: 'dev_spacer',
                  style: { borderWidth: '0dp', padding: '0dp' },
                  placement: { mode: 'flow', width: 'wrap', height: '1dp', flexGrow: 1 },
                },
                {
                  type: 'container',
                  id: 'dev_pill',
                  style: {
                    bgColor: '${constant.colors.indigoSoft}',
                    borderColor: '${constant.colors.indigoBorder}',
                    borderWidth: '1dp',
                    radius: '999dp',
                    paddingLeft: '12dp',
                    paddingRight: '14dp',
                  },
                  layout: {
                    type: 'flex',
                    flexFlow: 'row',
                    mainAlign: 'center',
                    crossAlign: 'center',
                    gap: '6dp',
                  },
                  placement: { mode: 'flow', width: 'wrap', height: '36dp' },
                  children: [
                    {
                      type: 'container',
                      id: 'dev_dot',
                      style: {
                        bgColor: '${constant.colors.indigo}',
                        radius: '999dp',
                        borderWidth: '0dp',
                      },
                      placement: { mode: 'flow', width: '8dp', height: '8dp' },
                    },
                    {
                      type: 'label',
                      id: 'dev_pill_lbl',
                      labelProps: { text: '2 Running • 1.84 kW' },
                      style: { fontSize: 12, textColor: '${constant.colors.indigo}' },
                      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                    },
                  ],
                },
                makeClockPill('dev'),
              ],
            },
            // Row 1: Robot Vacuum (card_vacuum) + Washer & Dryer (card_washer)
            {
              type: 'container',
              id: 'dev_row_top',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '246dp' },
              children: [
                {
                  type: 'templateRef',
                  id: 'dev_vacuum_card',
                  templateId: 'card_vacuum',
                  overrides: { '': { placement: { width: '440dp', height: 'match' } } },
                  placement: { mode: 'flow', width: '440dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'dev_washer_card',
                  templateId: 'card_washer',
                  overrides: { '': { placement: { width: '440dp', height: 'match' } } },
                  placement: { mode: 'flow', width: '440dp', height: 'match', flexGrow: 1 },
                },
              ],
            },
            // Row 2: Living Speaker (card_media_player) + Home Energy (card_energy)
            {
              type: 'container',
              id: 'dev_row_bottom',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '234dp', flexGrow: 1 },
              children: [
                {
                  type: 'templateRef',
                  id: 'dev_media_card',
                  templateId: 'card_media_player',
                  overrides: { '': { placement: { width: '440dp', height: 'match' } } },
                  placement: { mode: 'flow', width: '440dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'dev_energy_card',
                  templateId: 'card_energy',
                  overrides: { '': { placement: { width: '440dp', height: 'match' } } },
                  placement: { mode: 'flow', width: '440dp', height: 'match', flexGrow: 1 },
                },
              ],
            },
          ],
        },
      ],
    },

    // Screen 6: Minimalist Cards & Sensors Gallery (Prewarmed static screen — zero switch lag!)
    'screens/minimalist_cards.json': {
      type: 'viewScreen',
      id: 'minimalist_cards',
      style: { bgColor: '${constant.colors.bg}', padding: '0dp' },
      layout: {
        type: 'flex',
        flexFlow: 'row',
        mainAlign: 'start',
        crossAlign: 'stretch',
        gap: '0dp',
      },
      placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
      children: [
        makeRail('cards', 'cards'),
        {
          type: 'container',
          id: 'cards_rail_divider',
          style: { bgColor: '${constant.colors.border}', borderWidth: '0dp', padding: '0dp' },
          placement: { mode: 'flow', width: '1dp', height: 'match' },
        },
        {
          type: 'container',
          id: 'cards_content',
          style: {
            borderWidth: '0dp',
            paddingTop: '16dp',
            paddingBottom: '18dp',
            paddingLeft: '20dp',
            paddingRight: '20dp',
          },
          layout: {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'start',
            crossAlign: 'stretch',
            gap: '14dp',
          },
          placement: { mode: 'flow', width: 'wrap', height: 'match', flexGrow: 1 },
          children: [
            // Header — keeps direct child `btn_back_home` for E2E contract
            {
              type: 'container',
              id: 'cards_header',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'start',
                crossAlign: 'center',
                gap: '10dp',
              },
              placement: { mode: 'flow', width: 'match', height: '42dp' },
              children: [
                {
                  type: 'label',
                  id: 'cards_title',
                  labelProps: { text: 'Minimalist Cards & Sensors' },
                  style: { fontSize: 22, textColor: '${constant.colors.textPrimary}' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'container',
                  id: 'cards_header_spacer',
                  style: { borderWidth: '0dp', padding: '0dp' },
                  placement: { mode: 'flow', width: 'wrap', height: '1dp', flexGrow: 1 },
                },
                {
                  type: 'container',
                  id: 'aqi_pill',
                  style: {
                    bgColor: '${constant.colors.emeraldSoft}',
                    borderColor: '${constant.colors.emeraldBorder}',
                    borderWidth: '1dp',
                    radius: '999dp',
                    paddingLeft: '12dp',
                    paddingRight: '14dp',
                  },
                  layout: {
                    type: 'flex',
                    flexFlow: 'row',
                    mainAlign: 'center',
                    crossAlign: 'center',
                    gap: '6dp',
                  },
                  placement: { mode: 'flow', width: 'wrap', height: '36dp' },
                  children: [
                    {
                      type: 'container',
                      id: 'aqi_dot',
                      style: {
                        bgColor: '${constant.colors.emerald}',
                        radius: '999dp',
                        borderWidth: '0dp',
                      },
                      placement: { mode: 'flow', width: '8dp', height: '8dp' },
                    },
                    {
                      type: 'label',
                      id: 'aqi_lbl',
                      labelProps: { text: 'AQI Good • PM 16' },
                      style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                    },
                  ],
                },
                {
                  type: 'button',
                  id: 'btn_back_home',
                  style: {
                    bgColor: '${constant.colors.darkPill}',
                    borderWidth: '0dp',
                    radius: '999dp',
                    paddingLeft: '12dp',
                    paddingRight: '16dp',
                  },
                  layout: {
                    type: 'flex',
                    flexFlow: 'row',
                    mainAlign: 'center',
                    crossAlign: 'center',
                    gap: '5dp',
                  },
                  placement: { mode: 'flow', width: 'wrap', height: '36dp' },
                  events: [{ type: 'clicked', action: 'back_home_btn' }],
                  children: [
                    makeVectorIcon('back_home_arr', 12, ICON_STROKES.chevLeft12('#FFFFFF')),
                    {
                      type: 'label',
                      id: 'btn_back_home_lbl',
                      labelProps: { text: 'Home' },
                      style: { fontSize: 13, textColor: '#FFFFFF' },
                      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                    },
                  ],
                },
              ],
            },
            // Row 1: 4 Compact KPI Sensors with 4 distinct vector icons
            {
              type: 'container',
              id: 'sensors_row',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '138dp' },
              children: [
                {
                  type: 'templateRef',
                  id: 'kpi_temp',
                  templateId: 'card_sensor',
                  placement: { mode: 'flow', width: '210dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'kpi_humidity',
                  templateId: 'card_sensor',
                  overrides: {
                    'header_row/icon_badge': {
                      style: { bgColor: '${constant.colors.indigoSoft}' },
                    },
                    'header_row/icon_badge/sensor_ico/ico_a': {
                      lineProps: { points: ICON_STROKES.droplet18Points.a },
                      style: { lineColor: '${constant.colors.indigo}' },
                    },
                    'header_row/icon_badge/sensor_ico/ico_b': {
                      lineProps: { points: ICON_STROKES.droplet18Points.b },
                      style: { lineColor: '${constant.colors.indigo}' },
                    },
                    'header_row/title': { labelProps: { text: 'Humidity' } },
                    reading_value: { labelProps: { text: '52%' } },
                    reading_sub: {
                      labelProps: { text: 'Balanced' },
                      style: { textColor: '${constant.colors.indigo}' },
                    },
                  },
                  placement: { mode: 'flow', width: '210dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'kpi_living_air',
                  templateId: 'card_sensor',
                  overrides: {
                    'header_row/icon_badge': { style: { bgColor: '${constant.colors.amberSoft}' } },
                    'header_row/icon_badge/sensor_ico/ico_a': {
                      lineProps: { points: ICON_STROKES.wind18Points.a },
                      style: { lineColor: '${constant.colors.amber}' },
                    },
                    'header_row/icon_badge/sensor_ico/ico_b': {
                      lineProps: { points: ICON_STROKES.wind18Points.b },
                      style: { lineColor: '${constant.colors.amber}' },
                    },
                    'header_row/title': { labelProps: { text: 'Living Air' } },
                    reading_value: { labelProps: { text: '23.5°C' } },
                    reading_sub: {
                      labelProps: { text: 'CO2 420 ppm' },
                      style: { textColor: '${constant.colors.amberText}' },
                    },
                  },
                  placement: { mode: 'flow', width: '210dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'kpi_aqi',
                  templateId: 'card_sensor',
                  overrides: {
                    'header_row/icon_badge': {
                      style: { bgColor: '${constant.colors.emeraldSoft}' },
                    },
                    'header_row/icon_badge/sensor_ico/ico_a': {
                      lineProps: { points: ICON_STROKES.shieldCheck18Points.a },
                      style: { lineColor: '${constant.colors.emerald}' },
                    },
                    'header_row/icon_badge/sensor_ico/ico_b': {
                      lineProps: { points: ICON_STROKES.shieldCheck18Points.b },
                      style: { lineColor: '${constant.colors.emerald}' },
                    },
                    'header_row/title': { labelProps: { text: 'Air Quality' } },
                    reading_value: { labelProps: { text: 'PM 16' } },
                    reading_sub: { labelProps: { text: 'Fresh • Clean' } },
                  },
                  placement: { mode: 'flow', width: '210dp', height: 'match', flexGrow: 1 },
                },
              ],
            },
            // Row 2: 3-Tier Minimalist card_battery Showcase (OK 10dp / WARN 6dp / LOW 3dp)
            {
              type: 'container',
              id: 'battery_row',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '250dp' },
              children: [
                {
                  type: 'templateRef',
                  id: 'gallery_bat_ok',
                  templateId: 'card_battery',
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'gallery_bat_warn',
                  templateId: 'card_battery',
                  overrides: {
                    '': { style: { borderColor: '${constant.colors.amberBorder}' } },
                    'header_row/icon_badge': { style: { bgColor: '${constant.colors.amberSoft}' } },
                    'header_row/icon_badge/bat_shell': {
                      style: { borderColor: '${constant.colors.amber}' },
                    },
                    'header_row/icon_badge/bat_shell/bat_core': {
                      style: { bgColor: '${constant.colors.amber}' },
                      placement: { width: '6dp' },
                    },
                    'header_row/icon_badge/bat_cap': {
                      style: { bgColor: '${constant.colors.amber}' },
                    },
                    'header_row/title_col/title': { labelProps: { text: 'Door Lock' } },
                    'header_row/title_col/subtitle': { labelProps: { text: 'Warn Tier (<=50%)' } },
                    'header_row/state_pill': {
                      style: {
                        bgColor: '${constant.colors.amberSoft}',
                        borderColor: '${constant.colors.amberBorder}',
                      },
                    },
                    'header_row/state_pill/state_pill_label': {
                      labelProps: { text: 'WARN' },
                      style: { textColor: '${constant.colors.amberText}' },
                    },
                    'value_row/level_text': { labelProps: { text: '42%' } },
                    'value_row/charger_text': { labelProps: { text: 'Battery • 3.82V' } },
                    level_bar: {
                      rangeProps: { value: 42 },
                      style: { bgColor: '${constant.colors.amberSoft}' },
                      partStyles: { indicator: { style: { bgColor: '${constant.colors.amber}' } } },
                    },
                  },
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'gallery_bat_low',
                  templateId: 'card_battery',
                  overrides: {
                    '': { style: { borderColor: '${constant.colors.roseBorder}' } },
                    'header_row/icon_badge': { style: { bgColor: '${constant.colors.roseSoft}' } },
                    'header_row/icon_badge/bat_shell': {
                      style: { borderColor: '${constant.colors.rose}' },
                    },
                    'header_row/icon_badge/bat_shell/bat_core': {
                      style: { bgColor: '${constant.colors.rose}' },
                      placement: { width: '3dp' },
                    },
                    'header_row/icon_badge/bat_cap': {
                      style: { bgColor: '${constant.colors.rose}' },
                    },
                    'header_row/title_col/title': { labelProps: { text: 'Leak Sensor' } },
                    'header_row/title_col/subtitle': { labelProps: { text: 'Low Tier (<=20%)' } },
                    'header_row/state_pill': {
                      style: {
                        bgColor: '${constant.colors.roseSoft}',
                        borderColor: '${constant.colors.roseBorder}',
                      },
                    },
                    'header_row/state_pill/state_pill_label': {
                      labelProps: { text: 'LOW' },
                      style: { textColor: '${constant.colors.roseText}' },
                    },
                    'value_row/level_text': { labelProps: { text: '14%' } },
                    'value_row/charger_text': { labelProps: { text: 'Replace Soon' } },
                    level_bar: {
                      rangeProps: { value: 14 },
                      style: { bgColor: '${constant.colors.roseSoft}' },
                      partStyles: { indicator: { style: { bgColor: '${constant.colors.rose}' } } },
                    },
                  },
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                },
              ],
            },
            // Row 3: Quick Scene Strip (Sunrise / Play / Shield vector icons)
            {
              type: 'container',
              id: 'scenes_strip',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '82dp' },
              children: [
                {
                  type: 'templateRef',
                  id: 'scene_morning',
                  templateId: 'card_scene',
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'scene_movie',
                  templateId: 'card_scene',
                  overrides: {
                    icon_badge: { style: { bgColor: '${constant.colors.indigoSoft}' } },
                    'icon_badge/scene_ico/ico_a': {
                      lineProps: { points: ICON_STROKES.play18Points.a },
                      style: { lineColor: '${constant.colors.indigo}' },
                    },
                    'icon_badge/scene_ico/ico_b': {
                      lineProps: { points: ICON_STROKES.play18Points.b },
                      style: { lineColor: '${constant.colors.indigo}' },
                    },
                    'title_col/title': { labelProps: { text: 'Movie Night' } },
                    'title_col/subtitle': { labelProps: { text: 'Dim 20% • Blinds' } },
                    trigger_btn: { style: { bgColor: '${constant.colors.indigoSoft}' } },
                    'trigger_btn/trigger_btn_lbl': {
                      labelProps: { text: 'Active' },
                      style: { textColor: '${constant.colors.indigo}' },
                    },
                  },
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                },
                {
                  type: 'templateRef',
                  id: 'scene_away',
                  templateId: 'card_scene',
                  overrides: {
                    icon_badge: { style: { bgColor: '${constant.colors.emeraldSoft}' } },
                    'icon_badge/scene_ico/ico_a': {
                      lineProps: { points: ICON_STROKES.shieldCheck18Points.a },
                      style: { lineColor: '${constant.colors.emerald}' },
                    },
                    'icon_badge/scene_ico/ico_b': {
                      lineProps: { points: ICON_STROKES.shieldCheck18Points.b },
                      style: { lineColor: '${constant.colors.emerald}' },
                    },
                    'title_col/title': { labelProps: { text: 'Away Guard' } },
                    'title_col/subtitle': { labelProps: { text: 'All Off • Armed' } },
                  },
                  placement: { mode: 'flow', width: '280dp', height: 'match', flexGrow: 1 },
                },
              ],
            },
          ],
        },
      ],
    },

    // Screen 4: System & Panel Settings (Prewarmed static screen)
    'screens/system_settings.json': {
      type: 'viewScreen',
      id: 'system_settings',
      style: { bgColor: '${constant.colors.bg}', padding: '0dp' },
      layout: {
        type: 'flex',
        flexFlow: 'row',
        mainAlign: 'start',
        crossAlign: 'stretch',
        gap: '0dp',
      },
      placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
      children: [
        makeRail('set', 'settings'),
        {
          type: 'container',
          id: 'set_rail_divider',
          style: { bgColor: '${constant.colors.border}', borderWidth: '0dp', padding: '0dp' },
          placement: { mode: 'flow', width: '1dp', height: 'match' },
        },
        {
          type: 'container',
          id: 'set_content',
          style: {
            borderWidth: '0dp',
            paddingTop: '16dp',
            paddingBottom: '18dp',
            paddingLeft: '20dp',
            paddingRight: '20dp',
          },
          layout: {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'start',
            crossAlign: 'stretch',
            gap: '14dp',
          },
          placement: { mode: 'flow', width: 'wrap', height: 'match', flexGrow: 1 },
          children: [
            {
              type: 'container',
              id: 'set_header',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'start',
                crossAlign: 'center',
                gap: '10dp',
              },
              placement: { mode: 'flow', width: 'match', height: '42dp' },
              children: [
                {
                  type: 'label',
                  id: 'set_title',
                  labelProps: { text: 'System & Panel Settings' },
                  style: { fontSize: 22, textColor: '${constant.colors.textPrimary}' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'container',
                  id: 'set_spacer',
                  style: { borderWidth: '0dp', padding: '0dp' },
                  placement: { mode: 'flow', width: 'wrap', height: '1dp', flexGrow: 1 },
                },
                {
                  type: 'container',
                  id: 'set_hw_pill',
                  style: {
                    bgColor: '${constant.colors.navActiveSoft}',
                    borderColor: '${constant.colors.navActiveBorder}',
                    borderWidth: '1dp',
                    radius: '999dp',
                    paddingLeft: '12dp',
                    paddingRight: '14dp',
                  },
                  layout: {
                    type: 'flex',
                    flexFlow: 'row',
                    mainAlign: 'center',
                    crossAlign: 'center',
                    gap: '6dp',
                  },
                  placement: { mode: 'flow', width: 'wrap', height: '36dp' },
                  children: [
                    {
                      type: 'label',
                      id: 'set_hw_lbl',
                      labelProps: { text: 'ESP32-P4 • 1024x600' },
                      style: { fontSize: 12, textColor: '${constant.colors.navActive}' },
                      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                    },
                  ],
                },
                makeClockPill('set'),
              ],
            },
            // Row 1: Display & Touch | Network & Matter
            {
              type: 'container',
              id: 'set_row_1',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '240dp', flexGrow: 1 },
              children: [
                {
                  type: 'container',
                  id: 'set_display_card',
                  styleRefs: ['launcher.card'],
                  style: { borderColor: '${constant.colors.skyBorder}' },
                  layout: {
                    type: 'flex',
                    flexFlow: 'column',
                    mainAlign: 'spaceBetween',
                    crossAlign: 'stretch',
                    gap: '12dp',
                  },
                  placement: { mode: 'flow', width: '400dp', height: 'match', flexGrow: 1 },
                  children: [
                    {
                      type: 'container',
                      id: 'disp_hdr',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'start',
                        crossAlign: 'center',
                        gap: '10dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: '42dp' },
                      children: [
                        {
                          type: 'container',
                          id: 'disp_badge',
                          style: {
                            bgColor: '${constant.colors.skySoft}',
                            radius: '999dp',
                            borderWidth: '0dp',
                            padding: '0dp',
                          },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                          },
                          placement: { mode: 'flow', width: '40dp', height: '40dp' },
                          children: [
                            makeVectorIcon(
                              'disp_ico',
                              20,
                              ICON_STROKES.display20('${constant.colors.sky}'),
                            ),
                          ],
                        },
                        {
                          type: 'container',
                          id: 'disp_tcol',
                          style: { borderWidth: '0dp', padding: '0dp' },
                          layout: {
                            type: 'flex',
                            flexFlow: 'column',
                            mainAlign: 'center',
                            crossAlign: 'start',
                            gap: '2dp',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: 'wrap', flexGrow: 1 },
                          children: [
                            {
                              type: 'label',
                              id: 'disp_title',
                              labelProps: { text: 'Display & Touch' },
                              style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                            {
                              type: 'label',
                              id: 'disp_sub',
                              labelProps: { text: 'EK79007 MIPI DSI • GT911' },
                              style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                      ],
                    },
                    {
                      type: 'container',
                      id: 'disp_bl_row',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'column',
                        mainAlign: 'start',
                        crossAlign: 'stretch',
                        gap: '6dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: 'wrap' },
                      children: [
                        {
                          type: 'container',
                          id: 'disp_bl_hdr',
                          style: { borderWidth: '0dp', padding: '0dp' },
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
                              id: 'disp_bl_lbl',
                              labelProps: { text: 'Backlight Brightness' },
                              style: {
                                fontSize: 12,
                                textColor: '${constant.colors.textSecondary}',
                              },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                            {
                              type: 'label',
                              id: 'disp_bl_val',
                              labelProps: { text: '85%' },
                              style: { fontSize: 13, textColor: '${constant.colors.sky}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                        {
                          type: 'slider',
                          id: 'disp_bl_slider',
                          rangeProps: { min: 10, max: 100, value: 85, step: 1 },
                          placement: { mode: 'flow', width: 'match', height: '28dp' },
                          style: {
                            bgColor: '${constant.colors.skySoft}',
                            radius: '10dp',
                            borderWidth: '0dp',
                          },
                          partStyles: {
                            indicator: {
                              style: { bgColor: '${constant.colors.sky}', radius: '10dp' },
                            },
                            knob: { style: { bgColor: '#FFFFFF', radius: '999dp', opacity: 0 } },
                          },
                        },
                      ],
                    },
                    {
                      type: 'container',
                      id: 'disp_autodim_row',
                      style: {
                        bgColor: '${constant.colors.sunken}',
                        borderWidth: '0dp',
                        radius: '12dp',
                        paddingLeft: '14dp',
                        paddingRight: '14dp',
                      },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                      },
                      placement: { mode: 'flow', width: 'match', height: '48dp' },
                      children: [
                        {
                          type: 'label',
                          id: 'disp_autodim_lbl',
                          labelProps: { text: 'Auto-Dim at Night' },
                          style: { fontSize: 13, textColor: '${constant.colors.textPrimary}' },
                          placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                        },
                        {
                          type: 'switch',
                          id: 'disp_autodim_sw',
                          toggleProps: { checked: true },
                          placement: { mode: 'flow', width: '50dp', height: '26dp' },
                          style: { bgColor: '#CBD5E1', radius: '999dp' },
                          partStyles: {
                            indicator: {
                              style: { radius: '999dp' },
                              stateStyles: {
                                checked: { bgColor: '${constant.colors.sky}', radius: '999dp' },
                              },
                            },
                            knob: { style: { bgColor: '#FFFFFF', radius: '999dp' } },
                          },
                        },
                      ],
                    },
                  ],
                },
                {
                  type: 'container',
                  id: 'set_net_card',
                  styleRefs: ['launcher.card'],
                  style: { borderColor: '${constant.colors.emeraldBorder}' },
                  layout: {
                    type: 'flex',
                    flexFlow: 'column',
                    mainAlign: 'spaceBetween',
                    crossAlign: 'stretch',
                    gap: '12dp',
                  },
                  placement: { mode: 'flow', width: '400dp', height: 'match', flexGrow: 1 },
                  children: [
                    {
                      type: 'container',
                      id: 'net_hdr',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                        gap: '10dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: '42dp' },
                      children: [
                        {
                          type: 'container',
                          id: 'net_badge',
                          style: {
                            bgColor: '${constant.colors.emeraldSoft}',
                            radius: '999dp',
                            borderWidth: '0dp',
                            padding: '0dp',
                          },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                          },
                          placement: { mode: 'flow', width: '40dp', height: '40dp' },
                          children: [
                            makeVectorIcon(
                              'wifi_ico',
                              20,
                              ICON_STROKES.wifi20('${constant.colors.emerald}'),
                            ),
                          ],
                        },
                        {
                          type: 'container',
                          id: 'net_tcol',
                          style: { borderWidth: '0dp', padding: '0dp' },
                          layout: {
                            type: 'flex',
                            flexFlow: 'column',
                            mainAlign: 'center',
                            crossAlign: 'start',
                            gap: '2dp',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: 'wrap', flexGrow: 1 },
                          children: [
                            {
                              type: 'label',
                              id: 'net_title',
                              labelProps: { text: 'Network & Matter' },
                              style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                            {
                              type: 'label',
                              id: 'net_sub',
                              labelProps: { text: 'Local Bus • Zero Cloud Latency' },
                              style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                        {
                          type: 'container',
                          id: 'net_pill',
                          styleRefs: ['launcher.pill'],
                          style: { bgColor: '${constant.colors.emeraldSoft}' },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: '26dp' },
                          children: [
                            {
                              type: 'label',
                              id: 'net_pill_lbl',
                              labelProps: { text: 'Online' },
                              style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                      ],
                    },
                    {
                      type: 'container',
                      id: 'net_info_row',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                        gap: '10dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: '42dp' },
                      children: [
                        {
                          type: 'container',
                          id: 'net_ip_box',
                          style: {
                            bgColor: '${constant.colors.sunkenSoft}',
                            borderColor: '${constant.colors.border}',
                            borderWidth: '1dp',
                            radius: '10dp',
                            paddingLeft: '12dp',
                            paddingRight: '12dp',
                          },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: '42dp', flexGrow: 1 },
                          children: [
                            {
                              type: 'label',
                              id: 'net_ip_lbl',
                              labelProps: { text: 'Matter • Local Thread' },
                              style: { fontSize: 12, textColor: '${constant.colors.textPrimary}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                        {
                          type: 'container',
                          id: 'net_rssi_box',
                          style: {
                            bgColor: '${constant.colors.sunkenSoft}',
                            borderColor: '${constant.colors.border}',
                            borderWidth: '1dp',
                            radius: '10dp',
                            paddingLeft: '12dp',
                            paddingRight: '12dp',
                          },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: '42dp', flexGrow: 1 },
                          children: [
                            {
                              type: 'label',
                              id: 'net_rssi_lbl',
                              labelProps: { text: 'Signal • -46 dBm' },
                              style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                      ],
                    },
                    {
                      type: 'container',
                      id: 'net_local_row',
                      style: {
                        bgColor: '${constant.colors.sunken}',
                        borderWidth: '0dp',
                        radius: '12dp',
                        paddingLeft: '14dp',
                        paddingRight: '14dp',
                      },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                      },
                      placement: { mode: 'flow', width: 'match', height: '48dp' },
                      children: [
                        {
                          type: 'label',
                          id: 'net_local_lbl',
                          labelProps: { text: 'Prefer Local Matter Control' },
                          style: { fontSize: 13, textColor: '${constant.colors.textPrimary}' },
                          placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                        },
                        {
                          type: 'switch',
                          id: 'net_local_sw',
                          toggleProps: { checked: true },
                          placement: { mode: 'flow', width: '50dp', height: '26dp' },
                          style: { bgColor: '#CBD5E1', radius: '999dp' },
                          partStyles: {
                            indicator: {
                              style: { radius: '999dp' },
                              stateStyles: {
                                checked: { bgColor: '${constant.colors.emerald}', radius: '999dp' },
                              },
                            },
                            knob: { style: { bgColor: '#FFFFFF', radius: '999dp' } },
                          },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            // Row 2: Audio & Haptics | Device Diagnostics
            {
              type: 'container',
              id: 'set_row_2',
              style: { borderWidth: '0dp', padding: '0dp' },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '14dp',
              },
              placement: { mode: 'flow', width: 'match', height: '240dp', flexGrow: 1 },
              children: [
                {
                  type: 'container',
                  id: 'set_audio_card',
                  styleRefs: ['launcher.card'],
                  style: { borderColor: '${constant.colors.roseBorder}' },
                  layout: {
                    type: 'flex',
                    flexFlow: 'column',
                    mainAlign: 'spaceBetween',
                    crossAlign: 'stretch',
                    gap: '12dp',
                  },
                  placement: { mode: 'flow', width: '400dp', height: 'match', flexGrow: 1 },
                  children: [
                    {
                      type: 'container',
                      id: 'aud_hdr',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'start',
                        crossAlign: 'center',
                        gap: '10dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: '42dp' },
                      children: [
                        {
                          type: 'container',
                          id: 'aud_badge',
                          style: {
                            bgColor: '${constant.colors.roseSoft}',
                            radius: '999dp',
                            borderWidth: '0dp',
                            padding: '0dp',
                          },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                          },
                          placement: { mode: 'flow', width: '40dp', height: '40dp' },
                          children: [
                            makeVectorIcon(
                              'aud_ico',
                              20,
                              ICON_STROKES.speaker20('${constant.colors.rose}'),
                            ),
                          ],
                        },
                        {
                          type: 'container',
                          id: 'aud_tcol',
                          style: { borderWidth: '0dp', padding: '0dp' },
                          layout: {
                            type: 'flex',
                            flexFlow: 'column',
                            mainAlign: 'center',
                            crossAlign: 'start',
                            gap: '2dp',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: 'wrap', flexGrow: 1 },
                          children: [
                            {
                              type: 'label',
                              id: 'aud_title',
                              labelProps: { text: 'Audio & Haptics' },
                              style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                            {
                              type: 'label',
                              id: 'aud_sub',
                              labelProps: { text: 'ES8311 Codec • Panel Chimes' },
                              style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                      ],
                    },
                    {
                      type: 'container',
                      id: 'aud_vol_block',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'column',
                        mainAlign: 'start',
                        crossAlign: 'stretch',
                        gap: '6dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: 'wrap' },
                      children: [
                        {
                          type: 'container',
                          id: 'aud_vol_hdr',
                          style: { borderWidth: '0dp', padding: '0dp' },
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
                              id: 'aud_vol_lbl',
                              labelProps: { text: 'Chime Volume' },
                              style: {
                                fontSize: 12,
                                textColor: '${constant.colors.textSecondary}',
                              },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                            {
                              type: 'label',
                              id: 'aud_vol_val',
                              labelProps: { text: '60%' },
                              style: { fontSize: 13, textColor: '${constant.colors.roseText}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                        {
                          type: 'slider',
                          id: 'aud_vol_slider',
                          rangeProps: { min: 0, max: 100, value: 60, step: 1 },
                          placement: { mode: 'flow', width: 'match', height: '28dp' },
                          style: {
                            bgColor: '${constant.colors.roseSoft}',
                            radius: '10dp',
                            borderWidth: '0dp',
                          },
                          partStyles: {
                            indicator: {
                              style: { bgColor: '${constant.colors.rose}', radius: '10dp' },
                            },
                            knob: { style: { bgColor: '#FFFFFF', radius: '999dp', opacity: 0 } },
                          },
                        },
                      ],
                    },
                    {
                      type: 'container',
                      id: 'aud_click_row',
                      style: {
                        bgColor: '${constant.colors.sunken}',
                        borderWidth: '0dp',
                        radius: '12dp',
                        paddingLeft: '14dp',
                        paddingRight: '14dp',
                      },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                      },
                      placement: { mode: 'flow', width: 'match', height: '48dp' },
                      children: [
                        {
                          type: 'label',
                          id: 'aud_click_lbl',
                          labelProps: { text: 'Touch Feedback Tone' },
                          style: { fontSize: 13, textColor: '${constant.colors.textPrimary}' },
                          placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                        },
                        {
                          type: 'switch',
                          id: 'aud_click_sw',
                          toggleProps: { checked: false },
                          placement: { mode: 'flow', width: '50dp', height: '26dp' },
                          style: { bgColor: '#CBD5E1', radius: '999dp' },
                          partStyles: {
                            indicator: {
                              style: { radius: '999dp' },
                              stateStyles: {
                                checked: { bgColor: '${constant.colors.rose}', radius: '999dp' },
                              },
                            },
                            knob: { style: { bgColor: '#FFFFFF', radius: '999dp' } },
                          },
                        },
                      ],
                    },
                  ],
                },
                {
                  type: 'container',
                  id: 'set_diag_card',
                  styleRefs: ['launcher.card'],
                  style: { borderColor: '${constant.colors.indigoBorder}' },
                  layout: {
                    type: 'flex',
                    flexFlow: 'column',
                    mainAlign: 'spaceBetween',
                    crossAlign: 'stretch',
                    gap: '12dp',
                  },
                  placement: { mode: 'flow', width: '400dp', height: 'match', flexGrow: 1 },
                  children: [
                    {
                      type: 'container',
                      id: 'diag_hdr',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'start',
                        crossAlign: 'center',
                        gap: '10dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: '42dp' },
                      children: [
                        {
                          type: 'container',
                          id: 'diag_badge',
                          style: {
                            bgColor: '${constant.colors.indigoSoft}',
                            radius: '999dp',
                            borderWidth: '0dp',
                            padding: '0dp',
                          },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                          },
                          placement: { mode: 'flow', width: '40dp', height: '40dp' },
                          children: [
                            makeVectorIcon(
                              'diag_ico',
                              20,
                              ICON_STROKES.pulse20('${constant.colors.indigo}'),
                            ),
                          ],
                        },
                        {
                          type: 'container',
                          id: 'diag_tcol',
                          style: { borderWidth: '0dp', padding: '0dp' },
                          layout: {
                            type: 'flex',
                            flexFlow: 'column',
                            mainAlign: 'center',
                            crossAlign: 'start',
                            gap: '2dp',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: 'wrap', flexGrow: 1 },
                          children: [
                            {
                              type: 'label',
                              id: 'diag_title',
                              labelProps: { text: 'Runtime & Diagnostics' },
                              style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                            {
                              type: 'label',
                              id: 'diag_sub',
                              labelProps: { text: 'Brookesia JSON UI AOT • v0.1.1' },
                              style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                      ],
                    },
                    {
                      type: 'container',
                      id: 'diag_chips',
                      style: { borderWidth: '0dp', padding: '0dp' },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                        gap: '10dp',
                      },
                      placement: { mode: 'flow', width: 'match', height: '42dp' },
                      children: [
                        {
                          type: 'container',
                          id: 'diag_c1',
                          style: {
                            bgColor: '${constant.colors.sunkenSoft}',
                            borderColor: '${constant.colors.border}',
                            borderWidth: '1dp',
                            radius: '10dp',
                            paddingLeft: '10dp',
                            paddingRight: '10dp',
                          },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: '42dp', flexGrow: 1 },
                          children: [
                            {
                              type: 'label',
                              id: 'diag_c1_lbl',
                              labelProps: { text: 'Prewarm • 7 Screens' },
                              style: { fontSize: 12, textColor: '${constant.colors.indigo}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                        {
                          type: 'container',
                          id: 'diag_c2',
                          style: {
                            bgColor: '${constant.colors.sunkenSoft}',
                            borderColor: '${constant.colors.border}',
                            borderWidth: '1dp',
                            radius: '10dp',
                            paddingLeft: '10dp',
                            paddingRight: '10dp',
                          },
                          layout: {
                            type: 'flex',
                            flexFlow: 'row',
                            mainAlign: 'center',
                            crossAlign: 'center',
                          },
                          placement: { mode: 'flow', width: 'wrap', height: '42dp', flexGrow: 1 },
                          children: [
                            {
                              type: 'label',
                              id: 'diag_c2_lbl',
                              labelProps: { text: '17 Card Templates' },
                              style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                            },
                          ],
                        },
                      ],
                    },
                    {
                      type: 'container',
                      id: 'diag_footer',
                      style: {
                        bgColor: '${constant.colors.sunken}',
                        borderWidth: '0dp',
                        radius: '12dp',
                        paddingLeft: '14dp',
                        paddingRight: '14dp',
                      },
                      layout: {
                        type: 'flex',
                        flexFlow: 'row',
                        mainAlign: 'spaceBetween',
                        crossAlign: 'center',
                      },
                      placement: { mode: 'flow', width: 'match', height: '48dp' },
                      children: [
                        {
                          type: 'label',
                          id: 'diag_theme_lbl',
                          labelProps: { text: 'Active Theme • Lumina Light' },
                          style: { fontSize: 13, textColor: '${constant.colors.textPrimary}' },
                          placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                        },
                        {
                          type: 'label',
                          id: 'diag_rev_lbl',
                          labelProps: { text: 'Rev 4.1' },
                          style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                          placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },

    'flows/main.json': {
      type: 'screenFlow',
      id: 'main',
      screens: allScreenIds,
      initial: 'smart_home_dashboard',
      transitions: buildNavTransitions(),
    },

    'root.aot.json': {
      screens: Object.fromEntries(allScreenIds.map((screenId) => [screenId, { prewarm: true }])),
    },
  };

  const needsScale = targetWidth !== 1024 || targetHeight !== 600;
  const finalFiles = needsScale
    ? (scaleNodeForResolution(
        files,
        targetWidth / 1024,
        targetHeight / 600,
        resolvedBoardLabel,
      ) as Record<string, unknown>)
    : files;
  markInteractiveProgressBars(finalFiles);

  return {
    bundle: { files: finalFiles },
    meta: {
      schemaVersion: '0.1.0',
      projectName:
        preset?.target === 'esp32s31' ? 'Smart Home Launcher S31' : 'Smart Home Launcher',
      canvasResolution: { width: targetWidth, height: targetHeight, density: 1 },
      screenShape: 'rect',
      targetBoard: preset?.target === 'esp32s31' ? 'esp32_s31_korvo1' : 'esp32_p4x_function_ev',
      viewport: { panX: 0, panY: 0, zoom: 1 },
      guides: [],
      nodes: Object.fromEntries(
        NAV_TABS.map((t) => [`/${t.screenId}`, { displayName: t.displayName }]),
      ),
    },
  };
}
