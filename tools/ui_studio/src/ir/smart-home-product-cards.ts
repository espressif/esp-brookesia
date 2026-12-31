// Product-grade Minimalist & Home Assistant inspired viewTemplate builders
// for Smart Control Panel, Smart Home, and Smart Doorbell / Security scenarios.
// All labels strictly use ASCII + U+00B0 ('°') + U+2022 ('•') for 100% LVGL Montserrat coverage.

export interface ProductStrokePoint {
  x: number;
  y: number;
}

export interface ProductVectorStroke {
  id?: string;
  points: ProductStrokePoint[];
  color: string;
  width?: number;
}

export const makeProductVectorIcon = (
  id: string,
  size: number,
  strokes: ProductVectorStroke[],
) => ({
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

export const PRODUCT_ICON_STROKES = {
  rooms20: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 3, y: 3 },
        { x: 9, y: 3 },
        { x: 9, y: 9 },
        { x: 3, y: 9 },
        { x: 3, y: 3 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 11, y: 3 },
        { x: 17, y: 3 },
        { x: 17, y: 9 },
        { x: 11, y: 9 },
        { x: 11, y: 3 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 3, y: 11 },
        { x: 9, y: 11 },
        { x: 9, y: 17 },
        { x: 3, y: 17 },
        { x: 3, y: 11 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 11, y: 11 },
        { x: 17, y: 11 },
        { x: 17, y: 17 },
        { x: 11, y: 17 },
        { x: 11, y: 11 },
      ],
      color,
      width: 2,
    },
  ],
  shield20: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 10, y: 2 },
        { x: 17, y: 5 },
        { x: 17, y: 11 },
        { x: 10, y: 18 },
        { x: 3, y: 11 },
        { x: 3, y: 5 },
        { x: 10, y: 2 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 7, y: 10 },
        { x: 9, y: 12 },
        { x: 14, y: 7 },
      ],
      color,
      width: 2,
    },
  ],
  bell20: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 4, y: 14 },
        { x: 16, y: 14 },
        { x: 14, y: 11 },
        { x: 14, y: 7 },
        { x: 10, y: 3 },
        { x: 6, y: 7 },
        { x: 6, y: 11 },
        { x: 4, y: 14 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 8, y: 17 },
        { x: 12, y: 17 },
      ],
      color,
      width: 2,
    },
  ],
  camera24: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 2, y: 6 },
        { x: 16, y: 6 },
        { x: 16, y: 18 },
        { x: 2, y: 18 },
        { x: 2, y: 6 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 16, y: 10 },
        { x: 22, y: 7 },
        { x: 22, y: 17 },
        { x: 16, y: 14 },
      ],
      color,
      width: 2,
    },
  ],
  lock20: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 4, y: 9 },
        { x: 16, y: 9 },
        { x: 16, y: 17 },
        { x: 4, y: 17 },
        { x: 4, y: 9 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 7, y: 9 },
        { x: 7, y: 5 },
        { x: 10, y: 3 },
        { x: 13, y: 5 },
        { x: 13, y: 9 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 10, y: 12 },
        { x: 10, y: 14 },
      ],
      color,
      width: 2,
    },
  ],
  bolt20: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 11, y: 2 },
        { x: 5, y: 11 },
        { x: 10, y: 11 },
        { x: 9, y: 18 },
        { x: 15, y: 9 },
        { x: 10, y: 9 },
        { x: 11, y: 2 },
      ],
      color,
      width: 2,
    },
  ],
  person20: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 8, y: 4 },
        { x: 12, y: 4 },
        { x: 13, y: 6 },
        { x: 12, y: 9 },
        { x: 8, y: 9 },
        { x: 7, y: 6 },
        { x: 8, y: 4 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 4, y: 17 },
        { x: 6, y: 12 },
        { x: 14, y: 12 },
        { x: 16, y: 17 },
      ],
      color,
      width: 2,
    },
  ],
  mic16: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 6, y: 2 },
        { x: 10, y: 2 },
        { x: 10, y: 9 },
        { x: 6, y: 9 },
        { x: 6, y: 2 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 4, y: 8 },
        { x: 5, y: 11 },
        { x: 11, y: 11 },
        { x: 12, y: 8 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 8, y: 11 },
        { x: 8, y: 14 },
      ],
      color,
      width: 2,
    },
  ],
  sun20: (color: string): ProductVectorStroke[] => [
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
  speaker20: (color: string): ProductVectorStroke[] => [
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
  prev16: (color: string): ProductVectorStroke[] => [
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
  next16: (color: string): ProductVectorStroke[] => [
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
  bulb16: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 5, y: 11 },
        { x: 4, y: 7 },
        { x: 6, y: 3 },
        { x: 10, y: 3 },
        { x: 12, y: 7 },
        { x: 11, y: 11 },
        { x: 5, y: 11 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 6, y: 14 },
        { x: 10, y: 14 },
      ],
      color,
      width: 2,
    },
  ],
  snow16: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 8, y: 2 },
        { x: 8, y: 14 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 3, y: 5 },
        { x: 13, y: 11 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 13, y: 5 },
        { x: 3, y: 11 },
      ],
      color,
      width: 2,
    },
  ],
  blinds16: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 3, y: 4 },
        { x: 13, y: 4 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 3, y: 8 },
        { x: 13, y: 8 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 3, y: 12 },
        { x: 13, y: 12 },
      ],
      color,
      width: 2,
    },
  ],
  fan16: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 8, y: 8 },
        { x: 6, y: 3 },
        { x: 10, y: 3 },
        { x: 8, y: 8 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 8, y: 8 },
        { x: 13, y: 10 },
        { x: 11, y: 13 },
        { x: 8, y: 8 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 8, y: 8 },
        { x: 3, y: 11 },
        { x: 5, y: 13 },
        { x: 8, y: 8 },
      ],
      color,
      width: 2,
    },
  ],
  // Appliances nav icon (washer / smart home appliance silhouette)
  appliances20: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 4, y: 3 },
        { x: 16, y: 3 },
        { x: 16, y: 17 },
        { x: 4, y: 17 },
        { x: 4, y: 3 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 4, y: 7 },
        { x: 16, y: 7 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 10, y: 10 },
        { x: 13, y: 12 },
        { x: 10, y: 15 },
        { x: 7, y: 12 },
        { x: 10, y: 10 },
      ],
      color,
      width: 2,
    },
  ],
  // Air purifier / breeze waves
  purifier20: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 3, y: 6 },
        { x: 13, y: 6 },
        { x: 15, y: 4 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 3, y: 10 },
        { x: 17, y: 10 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 3, y: 14 },
        { x: 12, y: 14 },
        { x: 14, y: 16 },
      ],
      color,
      width: 2,
    },
  ],
  // Robot vacuum disc
  vacuum20: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 10, y: 3 },
        { x: 15, y: 5 },
        { x: 17, y: 10 },
        { x: 15, y: 15 },
        { x: 10, y: 17 },
        { x: 5, y: 15 },
        { x: 3, y: 10 },
        { x: 5, y: 5 },
        { x: 10, y: 3 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 10, y: 8 },
        { x: 12, y: 10 },
        { x: 10, y: 12 },
        { x: 8, y: 10 },
        { x: 10, y: 8 },
      ],
      color,
      width: 2,
    },
  ],
  // Washer drum
  washer20: (color: string): ProductVectorStroke[] => [
    {
      points: [
        { x: 4, y: 3 },
        { x: 16, y: 3 },
        { x: 16, y: 17 },
        { x: 4, y: 17 },
        { x: 4, y: 3 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 4, y: 7 },
        { x: 16, y: 7 },
      ],
      color,
      width: 2,
    },
    {
      points: [
        { x: 8, y: 12 },
        { x: 10, y: 10 },
        { x: 12, y: 12 },
        { x: 10, y: 14 },
        { x: 8, y: 12 },
      ],
      color,
      width: 2,
    },
  ],
};

const makeMiniPill = (id: string, text: string, active: boolean, activeBg: string) => ({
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
      style: { fontSize: 12, textColor: active ? '#FFFFFF' : '${constant.colors.textSecondary}' },
      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
    },
  ],
});

export function createProductCardTemplates(): Record<string, unknown> {
  return {
    // 6. Smart Doorbell & Intercom Card
    'templates/card_doorbell.json': {
      type: 'viewTemplate',
      id: 'card_doorbell',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        style: { borderColor: '${constant.colors.navActiveBorder}' },
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'stretch',
          gap: '10dp',
        },
        placement: { mode: 'flow', width: '520dp', height: '250dp' },
        children: [
          {
            type: 'container',
            id: 'header_row',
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
                id: 'icon_badge',
                style: {
                  bgColor: '${constant.colors.navActiveSoft}',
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
                  makeProductVectorIcon(
                    'bell_ico',
                    20,
                    PRODUCT_ICON_STROKES.bell20('${constant.colors.navActive}'),
                  ),
                ],
              },
              {
                type: 'container',
                id: 'title_col',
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
                    id: 'title',
                    labelProps: { text: 'Front Doorbell' },
                    style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'subtitle',
                    labelProps: { text: '1080p Local • Last Ring 18:42' },
                    style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'container',
                id: 'status_pill',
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
                  gap: '5dp',
                },
                placement: { mode: 'flow', width: 'wrap', height: '26dp' },
                children: [
                  {
                    type: 'container',
                    id: 'live_dot',
                    style: {
                      bgColor: '${constant.colors.emerald}',
                      radius: '999dp',
                      borderWidth: '0dp',
                    },
                    placement: { mode: 'flow', width: '6dp', height: '6dp' },
                  },
                  {
                    type: 'label',
                    id: 'status_lbl',
                    labelProps: { text: 'Live Feed' },
                    style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
            ],
          },
          {
            type: 'container',
            id: 'preview_stage',
            style: {
              bgColor: '${constant.colors.darkPill}',
              radius: '14dp',
              borderWidth: '0dp',
              padding: '14dp',
            },
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '12dp',
            },
            placement: { mode: 'flow', width: 'match', height: '110dp', flexGrow: 1 },
            children: [
              {
                type: 'container',
                id: 'cam_badge',
                style: { bgColor: '#1E293B', radius: '12dp', borderWidth: '0dp', padding: '0dp' },
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'center',
                  crossAlign: 'center',
                },
                placement: { mode: 'flow', width: '56dp', height: '56dp' },
                children: [
                  makeProductVectorIcon('cam_ico', 24, PRODUCT_ICON_STROKES.camera24('#38BDF8')),
                ],
              },
              {
                type: 'container',
                id: 'feed_info',
                style: { borderWidth: '0dp', padding: '0dp' },
                layout: {
                  type: 'flex',
                  flexFlow: 'column',
                  mainAlign: 'center',
                  crossAlign: 'start',
                  gap: '4dp',
                },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap', flexGrow: 1 },
                children: [
                  {
                    type: 'label',
                    id: 'feed_title',
                    labelProps: { text: 'Porch Camera • Standby' },
                    style: { fontSize: 15, textColor: '#FFFFFF' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'feed_meta',
                    labelProps: { text: 'Motion Clear • IR Auto • Two-Way Audio Ready' },
                    style: { fontSize: 12, textColor: '#94A3B8' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
            ],
          },
          {
            type: 'container',
            id: 'action_row',
            style: { borderWidth: '0dp', padding: '0dp' },
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '10dp',
            },
            placement: { mode: 'flow', width: 'match', height: '38dp' },
            children: [
              {
                type: 'button',
                id: 'btn_talk',
                style: {
                  bgColor: '${constant.colors.navActive}',
                  borderWidth: '0dp',
                  radius: '12dp',
                  padding: '0dp',
                },
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'center',
                  crossAlign: 'center',
                  gap: '6dp',
                },
                placement: { mode: 'flow', width: 'wrap', height: '38dp', flexGrow: 1 },
                children: [
                  makeProductVectorIcon('talk_ico', 16, PRODUCT_ICON_STROKES.mic16('#FFFFFF')),
                  {
                    type: 'label',
                    id: 'btn_talk_lbl',
                    labelProps: { text: 'Talk' },
                    style: { fontSize: 13, textColor: '#FFFFFF' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'button',
                id: 'btn_unlock',
                style: {
                  bgColor: '${constant.colors.emeraldSoft}',
                  borderColor: '${constant.colors.emeraldBorder}',
                  borderWidth: '1dp',
                  radius: '12dp',
                  padding: '0dp',
                },
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'center',
                  crossAlign: 'center',
                  gap: '6dp',
                },
                placement: { mode: 'flow', width: 'wrap', height: '38dp', flexGrow: 1 },
                children: [
                  {
                    type: 'label',
                    id: 'btn_unlock_lbl',
                    labelProps: { text: 'Unlock' },
                    style: { fontSize: 13, textColor: '${constant.colors.emeraldText}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'button',
                id: 'btn_mute',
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
                placement: { mode: 'flow', width: '88dp', height: '38dp' },
                children: [
                  {
                    type: 'label',
                    id: 'btn_mute_lbl',
                    labelProps: { text: 'Mute' },
                    style: { fontSize: 13, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
            ],
          },
        ],
      },
    },

    // 7. Smart Lock Card
    'templates/card_lock.json': {
      type: 'viewTemplate',
      id: 'card_lock',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        style: { borderColor: '${constant.colors.emeraldBorder}' },
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'stretch',
          gap: '10dp',
        },
        placement: { mode: 'flow', width: '340dp', height: '250dp' },
        children: [
          {
            type: 'container',
            id: 'header_row',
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
                id: 'icon_badge',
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
                  makeProductVectorIcon(
                    'lock_ico',
                    20,
                    PRODUCT_ICON_STROKES.lock20('${constant.colors.emerald}'),
                  ),
                ],
              },
              {
                type: 'container',
                id: 'title_col',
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
                    id: 'title',
                    labelProps: { text: 'Front Door Lock' },
                    style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'subtitle',
                    labelProps: { text: 'Auto-Lock On • Bat 94%' },
                    style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'container',
                id: 'state_pill',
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
                    id: 'state_lbl',
                    labelProps: { text: 'Locked' },
                    style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
            ],
          },
          {
            type: 'container',
            id: 'sensor_strip',
            style: {
              bgColor: '${constant.colors.sunkenSoft}',
              borderColor: '${constant.colors.border}',
              borderWidth: '1dp',
              radius: '12dp',
              paddingLeft: '12dp',
              paddingRight: '12dp',
            },
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
            },
            placement: { mode: 'flow', width: 'match', height: '42dp' },
            children: [
              {
                type: 'label',
                id: 'door_lbl',
                labelProps: { text: 'Door Contact' },
                style: { fontSize: 12, textColor: '${constant.colors.textSecondary}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
              {
                type: 'label',
                id: 'door_val',
                labelProps: { text: 'Closed • Sealed' },
                style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
            ],
          },
          {
            type: 'button',
            id: 'toggle_lock_btn',
            style: {
              bgColor: '${constant.colors.darkPill}',
              borderWidth: '0dp',
              radius: '14dp',
              padding: '0dp',
            },
            layout: { type: 'flex', flexFlow: 'row', mainAlign: 'center', crossAlign: 'center' },
            placement: { mode: 'flow', width: 'match', height: '44dp' },
            children: [
              {
                type: 'label',
                id: 'toggle_lock_lbl',
                labelProps: { text: 'Tap to Unlock' },
                style: { fontSize: 14, textColor: '#FFFFFF' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
            ],
          },
        ],
      },
    },

    // 8. Home Assistant Alarm Panel Card
    'templates/card_alarm.json': {
      type: 'viewTemplate',
      id: 'card_alarm',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        style: { borderColor: '${constant.colors.indigoBorder}' },
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'stretch',
          gap: '10dp',
        },
        placement: { mode: 'flow', width: '520dp', height: '216dp' },
        children: [
          {
            type: 'container',
            id: 'header_row',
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
                id: 'icon_badge',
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
                  makeProductVectorIcon(
                    'alarm_ico',
                    20,
                    PRODUCT_ICON_STROKES.shield20('${constant.colors.indigo}'),
                  ),
                ],
              },
              {
                type: 'container',
                id: 'title_col',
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
                    id: 'title',
                    labelProps: { text: 'Home Security' },
                    style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'subtitle',
                    labelProps: { text: 'Doors OK • Motion OK • Smoke OK' },
                    style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'container',
                id: 'arm_pill',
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
                    id: 'arm_lbl',
                    labelProps: { text: 'Armed Home' },
                    style: { fontSize: 12, textColor: '${constant.colors.indigo}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
            ],
          },
          {
            type: 'container',
            id: 'zone_chips',
            style: { borderWidth: '0dp', padding: '0dp' },
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: '38dp' },
            children: ['Front Door', 'Balcony', 'Kitchen', 'Smoke'].map((z, idx) => ({
              type: 'container',
              id: `zone_chip_${idx}`,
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
              placement: { mode: 'flow', width: 'wrap', height: '36dp', flexGrow: 1 },
              children: [
                {
                  type: 'container',
                  id: `zone_dot_${idx}`,
                  style: {
                    bgColor: '${constant.colors.emerald}',
                    radius: '999dp',
                    borderWidth: '0dp',
                  },
                  placement: { mode: 'flow', width: '6dp', height: '6dp' },
                },
                {
                  type: 'label',
                  id: `zone_lbl_${idx}`,
                  labelProps: { text: z },
                  style: { fontSize: 11, textColor: '${constant.colors.textPrimary}' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
              ],
            })),
          },
          {
            type: 'container',
            id: 'alarm_modes',
            style: { borderWidth: '0dp', padding: '0dp' },
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: '32dp' },
            children: [
              makeMiniPill('arm_disarm', 'Disarm', false, '${constant.colors.indigo}'),
              makeMiniPill('arm_home', 'Home', true, '${constant.colors.indigo}'),
              makeMiniPill('arm_away', 'Away', false, '${constant.colors.indigo}'),
              makeMiniPill('arm_night', 'Night', false, '${constant.colors.indigo}'),
            ],
          },
        ],
      },
    },

    // 9. Energy & Power Monitor Card
    'templates/card_energy.json': {
      type: 'viewTemplate',
      id: 'card_energy',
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
        placement: { mode: 'flow', width: '420dp', height: '234dp' },
        children: [
          {
            type: 'container',
            id: 'header_row',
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
                id: 'icon_badge',
                style: {
                  bgColor: '${constant.colors.amberSoft}',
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
                  makeProductVectorIcon(
                    'bolt_ico',
                    20,
                    PRODUCT_ICON_STROKES.bolt20('${constant.colors.amber}'),
                  ),
                ],
              },
              {
                type: 'container',
                id: 'title_col',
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
                    id: 'title',
                    labelProps: { text: 'Home Energy' },
                    style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'subtitle',
                    labelProps: { text: 'Today 12.6 kWh • Off-Peak' },
                    style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'label',
                id: 'power_now',
                labelProps: { text: '1.84 kW' },
                style: { fontSize: 20, textColor: '${constant.colors.amberText}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
            ],
          },
          {
            type: 'container',
            id: 'energy_kpis',
            style: { borderWidth: '0dp', padding: '0dp' },
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: '42dp' },
            children: [
              {
                type: 'container',
                id: 'kpi_solar',
                style: {
                  bgColor: '${constant.colors.emeraldSoft}',
                  borderColor: '${constant.colors.emeraldBorder}',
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
                placement: { mode: 'flow', width: 'wrap', height: '38dp', flexGrow: 1 },
                children: [
                  {
                    type: 'label',
                    id: 'kpi_solar_lbl',
                    labelProps: { text: 'Solar +1.2 kW' },
                    style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'container',
                id: 'kpi_grid',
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
                placement: { mode: 'flow', width: 'wrap', height: '38dp', flexGrow: 1 },
                children: [
                  {
                    type: 'label',
                    id: 'kpi_grid_lbl',
                    labelProps: { text: 'Grid 0.64 kW' },
                    style: { fontSize: 12, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'container',
                id: 'kpi_self',
                style: {
                  bgColor: '${constant.colors.amberSoft}',
                  borderColor: '${constant.colors.amberBorder}',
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
                placement: { mode: 'flow', width: 'wrap', height: '38dp', flexGrow: 1 },
                children: [
                  {
                    type: 'label',
                    id: 'kpi_self_lbl',
                    labelProps: { text: 'Self-Use 65%' },
                    style: { fontSize: 12, textColor: '${constant.colors.amberText}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
            ],
          },
          {
            type: 'container',
            id: 'load_bars',
            style: { borderWidth: '0dp', padding: '0dp' },
            layout: {
              type: 'flex',
              flexFlow: 'column',
              mainAlign: 'spaceBetween',
              crossAlign: 'stretch',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: 'wrap' },
            children: [
              {
                type: 'container',
                id: 'load_hvac',
                style: { borderWidth: '0dp', padding: '0dp' },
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
                    id: 'hvac_lbl',
                    labelProps: { text: 'HVAC 1.1 kW' },
                    style: { fontSize: 12, textColor: '${constant.colors.textSecondary}' },
                    placement: { mode: 'flow', width: '96dp', height: 'wrap' },
                  },
                  {
                    type: 'progressBar',
                    id: 'hvac_bar',
                    rangeProps: { min: 0, max: 100, value: 62, step: 1 },
                    placement: { mode: 'flow', width: 'wrap', height: '10dp', flexGrow: 1 },
                    style: {
                      bgColor: '${constant.colors.skySoft}',
                      radius: '5dp',
                      borderWidth: '0dp',
                    },
                    partStyles: {
                      indicator: { style: { bgColor: '${constant.colors.sky}', radius: '5dp' } },
                    },
                  },
                ],
              },
              {
                type: 'container',
                id: 'load_lights',
                style: { borderWidth: '0dp', padding: '0dp' },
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
                    id: 'lights_lbl',
                    labelProps: { text: 'Lights 0.3 kW' },
                    style: { fontSize: 12, textColor: '${constant.colors.textSecondary}' },
                    placement: { mode: 'flow', width: '96dp', height: 'wrap' },
                  },
                  {
                    type: 'progressBar',
                    id: 'lights_bar',
                    rangeProps: { min: 0, max: 100, value: 24, step: 1 },
                    placement: { mode: 'flow', width: 'wrap', height: '10dp', flexGrow: 1 },
                    style: {
                      bgColor: '${constant.colors.amberSoft}',
                      radius: '5dp',
                      borderWidth: '0dp',
                    },
                    partStyles: {
                      indicator: { style: { bgColor: '${constant.colors.amber}', radius: '5dp' } },
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    },

    // 10. Weather Forecast Card
    'templates/card_weather_forecast.json': {
      type: 'viewTemplate',
      id: 'card_weather_forecast',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        style: { borderColor: '${constant.colors.skyBorder}' },
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'stretch',
          gap: '10dp',
        },
        placement: { mode: 'flow', width: '280dp', height: '234dp' },
        children: [
          {
            type: 'container',
            id: 'header_row',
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
                id: 'icon_badge',
                style: {
                  bgColor: '${constant.colors.amberSoft}',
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
                  makeProductVectorIcon(
                    'wx_ico',
                    20,
                    PRODUCT_ICON_STROKES.sun20('${constant.colors.amber}'),
                  ),
                ],
              },
              {
                type: 'container',
                id: 'title_col',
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
                    id: 'title',
                    labelProps: { text: '24°C Sunny' },
                    style: { fontSize: 18, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'subtitle',
                    labelProps: { text: 'RH 52% • Wind 8 km/h' },
                    style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
            ],
          },
          {
            type: 'container',
            id: 'forecast_row',
            style: { borderWidth: '0dp', padding: '0dp' },
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'stretch',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: '72dp' },
            children: [
              ['Now', '24°'],
              ['15:00', '26°'],
              ['20:00', '21°'],
            ].map(([slot, temp], idx) => ({
              type: 'container',
              id: `fc_${idx + 1}`,
              style: {
                bgColor: '${constant.colors.sunkenSoft}',
                borderColor: '${constant.colors.border}',
                borderWidth: '1dp',
                radius: '12dp',
                padding: '8dp',
              },
              layout: {
                type: 'flex',
                flexFlow: 'column',
                mainAlign: 'center',
                crossAlign: 'center',
                gap: '4dp',
              },
              placement: { mode: 'flow', width: 'wrap', height: 'match', flexGrow: 1 },
              children: [
                {
                  type: 'label',
                  id: `fc_${idx + 1}_t`,
                  labelProps: { text: slot },
                  style: { fontSize: 11, textColor: '${constant.colors.textMuted}' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'label',
                  id: `fc_${idx + 1}_v`,
                  labelProps: { text: temp },
                  style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
              ],
            })),
          },
        ],
      },
    },

    // 11. Minimalist Person Presence Card
    'templates/card_person.json': {
      type: 'viewTemplate',
      id: 'card_person',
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
        placement: { mode: 'flow', width: '280dp', height: '78dp' },
        children: [
          {
            type: 'container',
            id: 'icon_badge',
            style: {
              bgColor: '${constant.colors.emeraldSoft}',
              radius: '999dp',
              borderWidth: '0dp',
              padding: '0dp',
            },
            layout: { type: 'flex', flexFlow: 'row', mainAlign: 'center', crossAlign: 'center' },
            placement: { mode: 'flow', width: '40dp', height: '40dp' },
            children: [
              makeProductVectorIcon(
                'person_ico',
                20,
                PRODUCT_ICON_STROKES.person20('${constant.colors.emerald}'),
              ),
            ],
          },
          {
            type: 'container',
            id: 'title_col',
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
                id: 'name',
                labelProps: { text: 'Alex' },
                style: { fontSize: 15, textColor: '${constant.colors.textPrimary}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
              {
                type: 'label',
                id: 'meta',
                labelProps: { text: 'Arrived • 18:20' },
                style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
            ],
          },
          {
            type: 'container',
            id: 'presence_pill',
            styleRefs: ['launcher.pill'],
            style: { bgColor: '${constant.colors.emeraldSoft}' },
            layout: { type: 'flex', flexFlow: 'row', mainAlign: 'center', crossAlign: 'center' },
            placement: { mode: 'flow', width: 'wrap', height: '26dp' },
            children: [
              {
                type: 'label',
                id: 'presence_lbl',
                labelProps: { text: 'Home' },
                style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
            ],
          },
        ],
      },
    },

    // 12. Minimalist Room Aggregate Card (4 quick device sub-buttons)
    'templates/card_room.json': {
      type: 'viewTemplate',
      id: 'card_room',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        style: { borderColor: '${constant.colors.navActiveBorder}' },
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'stretch',
          gap: '12dp',
        },
        placement: { mode: 'flow', width: '280dp', height: '234dp' },
        children: [
          {
            type: 'container',
            id: 'header_row',
            style: { borderWidth: '0dp', padding: '0dp' },
            layout: {
              type: 'flex',
              flexFlow: 'column',
              mainAlign: 'start',
              crossAlign: 'start',
              gap: '4dp',
            },
            placement: { mode: 'flow', width: 'match', height: 'wrap' },
            children: [
              {
                type: 'label',
                id: 'title',
                labelProps: { text: 'Living Room' },
                style: { fontSize: 18, textColor: '${constant.colors.textPrimary}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
              {
                type: 'label',
                id: 'subtitle',
                labelProps: { text: '23.4°C • 52% RH • 3 On' },
                style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
            ],
          },
          {
            type: 'container',
            id: 'quick_row',
            style: { borderWidth: '0dp', padding: '0dp' },
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: '48dp' },
            children: [
              {
                type: 'button',
                id: 'sub_light',
                style: {
                  bgColor: '${constant.colors.amberSoft}',
                  borderWidth: '0dp',
                  radius: '14dp',
                  padding: '0dp',
                },
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'center',
                  crossAlign: 'center',
                },
                placement: { mode: 'flow', width: '48dp', height: '48dp', flexGrow: 1 },
                children: [
                  makeProductVectorIcon(
                    'r_bulb',
                    16,
                    PRODUCT_ICON_STROKES.bulb16('${constant.colors.amber}'),
                  ),
                ],
              },
              {
                type: 'button',
                id: 'sub_ac',
                style: {
                  bgColor: '${constant.colors.skySoft}',
                  borderWidth: '0dp',
                  radius: '14dp',
                  padding: '0dp',
                },
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'center',
                  crossAlign: 'center',
                },
                placement: { mode: 'flow', width: '48dp', height: '48dp', flexGrow: 1 },
                children: [
                  makeProductVectorIcon(
                    'r_snow',
                    16,
                    PRODUCT_ICON_STROKES.snow16('${constant.colors.sky}'),
                  ),
                ],
              },
              {
                type: 'button',
                id: 'sub_blind',
                style: {
                  bgColor: '${constant.colors.indigoSoft}',
                  borderWidth: '0dp',
                  radius: '14dp',
                  padding: '0dp',
                },
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'center',
                  crossAlign: 'center',
                },
                placement: { mode: 'flow', width: '48dp', height: '48dp', flexGrow: 1 },
                children: [
                  makeProductVectorIcon(
                    'r_blind',
                    16,
                    PRODUCT_ICON_STROKES.blinds16('${constant.colors.indigo}'),
                  ),
                ],
              },
              {
                type: 'button',
                id: 'sub_fan',
                style: {
                  bgColor: '${constant.colors.tealSoft}',
                  borderWidth: '0dp',
                  radius: '14dp',
                  padding: '0dp',
                },
                layout: {
                  type: 'flex',
                  flexFlow: 'row',
                  mainAlign: 'center',
                  crossAlign: 'center',
                },
                placement: { mode: 'flow', width: '48dp', height: '48dp', flexGrow: 1 },
                children: [
                  makeProductVectorIcon(
                    'r_fan',
                    16,
                    PRODUCT_ICON_STROKES.fan16('${constant.colors.teal}'),
                  ),
                ],
              },
            ],
          },
        ],
      },
    },

    // 13. Reusable Media Player Card
    'templates/card_media_player.json': {
      type: 'viewTemplate',
      id: 'card_media_player',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        style: { borderColor: '${constant.colors.roseBorder}' },
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'stretch',
          gap: '10dp',
        },
        placement: { mode: 'flow', width: '280dp', height: '234dp' },
        children: [
          {
            type: 'container',
            id: 'media_hdr',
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
                id: 'media_badge',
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
                  makeProductVectorIcon(
                    'speaker_ico',
                    20,
                    PRODUCT_ICON_STROKES.speaker20('${constant.colors.rose}'),
                  ),
                ],
              },
              {
                type: 'container',
                id: 'media_title_col',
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
                    id: 'media_title',
                    labelProps: { text: 'Living Speaker' },
                    style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'media_sub',
                    labelProps: { text: 'Playing • Vol 30%' },
                    style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
            ],
          },
          {
            type: 'container',
            id: 'track_box',
            style: {
              bgColor: '${constant.colors.sunkenSoft}',
              borderColor: '${constant.colors.border}',
              borderWidth: '1dp',
              radius: '12dp',
              paddingTop: '10dp',
              paddingBottom: '10dp',
              paddingLeft: '12dp',
              paddingRight: '12dp',
            },
            layout: {
              type: 'flex',
              flexFlow: 'column',
              mainAlign: 'spaceBetween',
              crossAlign: 'stretch',
              gap: '6dp',
            },
            placement: { mode: 'flow', width: 'match', height: 'wrap' },
            children: [
              {
                type: 'label',
                id: 'track_name',
                labelProps: { text: 'Ambient Lounge' },
                style: { fontSize: 14, textColor: '${constant.colors.textPrimary}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
              {
                type: 'label',
                id: 'track_artist',
                labelProps: { text: 'Chill Beats • Living Audio' },
                style: { fontSize: 11, textColor: '${constant.colors.textMuted}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
              {
                type: 'progressBar',
                id: 'track_progress',
                rangeProps: { min: 0, max: 100, value: 58, step: 1 },
                placement: { mode: 'flow', width: 'match', height: '6dp' },
                style: {
                  bgColor: '${constant.colors.roseSoft}',
                  radius: '3dp',
                  borderWidth: '0dp',
                },
                partStyles: {
                  indicator: { style: { bgColor: '${constant.colors.rose}', radius: '3dp' } },
                },
              },
            ],
          },
          {
            type: 'container',
            id: 'media_controls',
            style: { borderWidth: '0dp', padding: '0dp' },
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: '38dp' },
            children: [
              {
                type: 'button',
                id: 'media_prev',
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
                placement: { mode: 'flow', width: '64dp', height: '38dp' },
                children: [
                  makeProductVectorIcon(
                    'prev_ico',
                    16,
                    PRODUCT_ICON_STROKES.prev16('${constant.colors.textPrimary}'),
                  ),
                ],
              },
              {
                type: 'button',
                id: 'media_pause',
                style: {
                  bgColor: '${constant.colors.rose}',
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
                placement: { mode: 'flow', width: 'wrap', height: '38dp', flexGrow: 1 },
                children: [
                  {
                    type: 'container',
                    id: 'pause_l',
                    commonProps: { clickable: false },
                    style: { bgColor: '#FFFFFF', radius: '1dp', borderWidth: '0dp' },
                    placement: { mode: 'flow', width: '3dp', height: '12dp' },
                  },
                  {
                    type: 'container',
                    id: 'pause_r',
                    commonProps: { clickable: false },
                    style: { bgColor: '#FFFFFF', radius: '1dp', borderWidth: '0dp' },
                    placement: { mode: 'flow', width: '3dp', height: '12dp' },
                  },
                ],
              },
              {
                type: 'button',
                id: 'media_next',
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
                placement: { mode: 'flow', width: '64dp', height: '38dp' },
                children: [
                  makeProductVectorIcon(
                    'next_ico',
                    16,
                    PRODUCT_ICON_STROKES.next16('${constant.colors.textPrimary}'),
                  ),
                ],
              },
            ],
          },
        ],
      },
    },

    // 14. Pro Thermostat Card (Whole-home HVAC / Underfloor Heating)
    'templates/card_thermostat_pro.json': {
      type: 'viewTemplate',
      id: 'card_thermostat_pro',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        style: { borderColor: '${constant.colors.skyBorder}' },
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'stretch',
          gap: '10dp',
        },
        placement: { mode: 'flow', width: '430dp', height: '240dp' },
        children: [
          {
            type: 'container',
            id: 'header_row',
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
                id: 'icon_badge',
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
                  makeProductVectorIcon(
                    'therm_ico',
                    16,
                    PRODUCT_ICON_STROKES.snow16('${constant.colors.sky}'),
                  ),
                ],
              },
              {
                type: 'container',
                id: 'title_col',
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
                    id: 'title',
                    labelProps: { text: 'Central Thermostat' },
                    style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'subtitle',
                    labelProps: { text: 'Indoor 23.4° • RH 52% • Eco Cool' },
                    style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'container',
                id: 'state_pill',
                styleRefs: ['launcher.pill'],
                style: { bgColor: '${constant.colors.skySoft}' },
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
                    id: 'state_lbl',
                    labelProps: { text: 'Cooling' },
                    style: { fontSize: 12, textColor: '${constant.colors.sky}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
            ],
          },
          {
            type: 'container',
            id: 'dial_row',
            style: {
              bgColor: '${constant.colors.sunkenSoft}',
              borderColor: '${constant.colors.border}',
              borderWidth: '1dp',
              radius: '14dp',
              paddingLeft: '16dp',
              paddingRight: '16dp',
            },
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
            },
            placement: { mode: 'flow', width: 'match', height: '66dp' },
            children: [
              {
                type: 'button',
                id: 'btn_minus',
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
                placement: { mode: 'flow', width: '48dp', height: '44dp' },
                children: [
                  {
                    type: 'label',
                    id: 'minus_lbl',
                    labelProps: { text: '-' },
                    style: { fontSize: 22, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'container',
                id: 'target_col',
                style: { borderWidth: '0dp', padding: '0dp' },
                layout: {
                  type: 'flex',
                  flexFlow: 'column',
                  mainAlign: 'center',
                  crossAlign: 'center',
                  gap: '2dp',
                },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                children: [
                  {
                    type: 'label',
                    id: 'target_temp',
                    labelProps: { text: '23.0°C' },
                    style: { fontSize: 26, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'target_hint',
                    labelProps: { text: 'Target Setpoint' },
                    style: { fontSize: 11, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'button',
                id: 'btn_plus',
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
                placement: { mode: 'flow', width: '48dp', height: '44dp' },
                children: [
                  {
                    type: 'label',
                    id: 'plus_lbl',
                    labelProps: { text: '+' },
                    style: { fontSize: 22, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
            ],
          },
          {
            type: 'container',
            id: 'mode_row',
            style: { borderWidth: '0dp', padding: '0dp' },
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: '32dp' },
            children: [
              makeMiniPill('tp_cool', 'Cool', true, '${constant.colors.sky}'),
              makeMiniPill('tp_heat', 'Heat', false, '${constant.colors.amber}'),
              makeMiniPill('tp_eco', 'Eco', false, '${constant.colors.emerald}'),
              makeMiniPill('tp_auto', 'Auto', false, '${constant.colors.indigo}'),
            ],
          },
        ],
      },
    },

    // 15. Air Purifier & Fresh Air Card
    'templates/card_air_purifier.json': {
      type: 'viewTemplate',
      id: 'card_air_purifier',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        style: { borderColor: '${constant.colors.emeraldBorder}' },
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'stretch',
          gap: '10dp',
        },
        placement: { mode: 'flow', width: '430dp', height: '240dp' },
        children: [
          {
            type: 'container',
            id: 'header_row',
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
                id: 'icon_badge',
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
                  makeProductVectorIcon(
                    'pur_ico',
                    20,
                    PRODUCT_ICON_STROKES.purifier20('${constant.colors.emerald}'),
                  ),
                ],
              },
              {
                type: 'container',
                id: 'title_col',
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
                    id: 'title',
                    labelProps: { text: 'Air Purifier Pro' },
                    style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'subtitle',
                    labelProps: { text: 'PM2.5 16 ug • CO2 420 ppm • 26 dB' },
                    style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'container',
                id: 'aqi_pill',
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
                    id: 'aqi_lbl',
                    labelProps: { text: 'Fresh' },
                    style: { fontSize: 12, textColor: '${constant.colors.emeraldText}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
            ],
          },
          {
            type: 'container',
            id: 'hepa_box',
            style: {
              bgColor: '${constant.colors.sunkenSoft}',
              borderColor: '${constant.colors.border}',
              borderWidth: '1dp',
              radius: '12dp',
              padding: '12dp',
            },
            layout: {
              type: 'flex',
              flexFlow: 'column',
              mainAlign: 'spaceBetween',
              crossAlign: 'stretch',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: 'wrap' },
            children: [
              {
                type: 'container',
                id: 'hepa_row',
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
                    id: 'hepa_lbl',
                    labelProps: { text: 'HEPA H13 Filter Life' },
                    style: { fontSize: 12, textColor: '${constant.colors.textSecondary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'hepa_pct',
                    labelProps: { text: '92%' },
                    style: { fontSize: 14, textColor: '${constant.colors.emeraldText}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'progressBar',
                id: 'hepa_bar',
                rangeProps: { min: 0, max: 100, value: 92, step: 1 },
                placement: { mode: 'flow', width: 'match', height: '10dp' },
                style: {
                  bgColor: '${constant.colors.emeraldSoft}',
                  radius: '5dp',
                  borderWidth: '0dp',
                },
                partStyles: {
                  indicator: { style: { bgColor: '${constant.colors.emerald}', radius: '5dp' } },
                },
              },
            ],
          },
          {
            type: 'container',
            id: 'mode_row',
            style: { borderWidth: '0dp', padding: '0dp' },
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: '32dp' },
            children: [
              makeMiniPill('pur_sleep', 'Sleep', false, '${constant.colors.emerald}'),
              makeMiniPill('pur_auto', 'Auto', true, '${constant.colors.emerald}'),
              makeMiniPill('pur_turbo', 'Turbo', false, '${constant.colors.emerald}'),
            ],
          },
        ],
      },
    },

    // 16. Robot Vacuum Card
    'templates/card_vacuum.json': {
      type: 'viewTemplate',
      id: 'card_vacuum',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        style: { borderColor: '${constant.colors.tealBorder}' },
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'stretch',
          gap: '10dp',
        },
        placement: { mode: 'flow', width: '430dp', height: '240dp' },
        children: [
          {
            type: 'container',
            id: 'header_row',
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
                id: 'icon_badge',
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
                  makeProductVectorIcon(
                    'vac_ico',
                    20,
                    PRODUCT_ICON_STROKES.vacuum20('${constant.colors.teal}'),
                  ),
                ],
              },
              {
                type: 'container',
                id: 'title_col',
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
                    id: 'title',
                    labelProps: { text: 'RoboVac S8' },
                    style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'subtitle',
                    labelProps: { text: 'Docked • Bat 98% • Last 46 m2' },
                    style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'container',
                id: 'state_pill',
                styleRefs: ['launcher.pill'],
                style: { bgColor: '${constant.colors.tealSoft}' },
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
                    id: 'state_lbl',
                    labelProps: { text: 'Ready' },
                    style: { fontSize: 12, textColor: '${constant.colors.teal}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
            ],
          },
          {
            type: 'container',
            id: 'vac_stats',
            style: {
              bgColor: '${constant.colors.sunkenSoft}',
              borderColor: '${constant.colors.border}',
              borderWidth: '1dp',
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
                id: 'vac_zone',
                labelProps: { text: 'Zone • Living + Hallway' },
                style: { fontSize: 13, textColor: '${constant.colors.textPrimary}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
              {
                type: 'label',
                id: 'vac_mode',
                labelProps: { text: 'Mop + Quiet' },
                style: { fontSize: 12, textColor: '${constant.colors.teal}' },
                placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              },
            ],
          },
          {
            type: 'container',
            id: 'vac_actions',
            style: { borderWidth: '0dp', padding: '0dp' },
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: '38dp' },
            children: [
              makeMiniPill('vac_clean', 'Clean', true, '${constant.colors.teal}'),
              makeMiniPill('vac_pause', 'Pause', false, '${constant.colors.teal}'),
              makeMiniPill('vac_dock', 'Dock', false, '${constant.colors.teal}'),
            ],
          },
        ],
      },
    },

    // 17. Smart Washer / Dryer Card
    'templates/card_washer.json': {
      type: 'viewTemplate',
      id: 'card_washer',
      node: {
        type: 'container',
        styleRefs: ['launcher.card'],
        style: { borderColor: '${constant.colors.indigoBorder}' },
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'stretch',
          gap: '10dp',
        },
        placement: { mode: 'flow', width: '430dp', height: '240dp' },
        children: [
          {
            type: 'container',
            id: 'header_row',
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
                id: 'icon_badge',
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
                  makeProductVectorIcon(
                    'wash_ico',
                    20,
                    PRODUCT_ICON_STROKES.washer20('${constant.colors.indigo}'),
                  ),
                ],
              },
              {
                type: 'container',
                id: 'title_col',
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
                    id: 'title',
                    labelProps: { text: 'Washer & Dryer' },
                    style: { fontSize: 16, textColor: '${constant.colors.textPrimary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'subtitle',
                    labelProps: { text: 'Cotton 40°C • Rinse Stage' },
                    style: { fontSize: 12, textColor: '${constant.colors.textMuted}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'container',
                id: 'eta_pill',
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
                    id: 'eta_lbl',
                    labelProps: { text: '24 min left' },
                    style: { fontSize: 12, textColor: '${constant.colors.indigo}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
            ],
          },
          {
            type: 'container',
            id: 'cycle_box',
            style: {
              bgColor: '${constant.colors.sunkenSoft}',
              borderColor: '${constant.colors.border}',
              borderWidth: '1dp',
              radius: '12dp',
              padding: '12dp',
            },
            layout: {
              type: 'flex',
              flexFlow: 'column',
              mainAlign: 'spaceBetween',
              crossAlign: 'stretch',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: 'wrap' },
            children: [
              {
                type: 'container',
                id: 'cycle_row',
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
                    id: 'cycle_lbl',
                    labelProps: { text: 'Cycle Progress • 1200 RPM' },
                    style: { fontSize: 12, textColor: '${constant.colors.textSecondary}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                  {
                    type: 'label',
                    id: 'cycle_pct',
                    labelProps: { text: '68%' },
                    style: { fontSize: 14, textColor: '${constant.colors.indigo}' },
                    placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  },
                ],
              },
              {
                type: 'progressBar',
                id: 'cycle_bar',
                rangeProps: { min: 0, max: 100, value: 68, step: 1 },
                placement: { mode: 'flow', width: 'match', height: '10dp' },
                style: {
                  bgColor: '${constant.colors.indigoSoft}',
                  radius: '5dp',
                  borderWidth: '0dp',
                },
                partStyles: {
                  indicator: { style: { bgColor: '${constant.colors.indigo}', radius: '5dp' } },
                },
              },
            ],
          },
          {
            type: 'container',
            id: 'wash_actions',
            style: { borderWidth: '0dp', padding: '0dp' },
            layout: {
              type: 'flex',
              flexFlow: 'row',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '8dp',
            },
            placement: { mode: 'flow', width: 'match', height: '38dp' },
            children: [
              makeMiniPill('wash_pause', 'Pause', true, '${constant.colors.indigo}'),
              makeMiniPill('wash_dry', 'Add Dry', false, '${constant.colors.indigo}'),
            ],
          },
        ],
      },
    },
  };
}
