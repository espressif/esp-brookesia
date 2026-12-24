import { tr } from '../i18n/index.ts';
import { createClimateHubBenchmarkBundle } from './benchmark-climate-hub.ts';
import {
  SMART_HOME_BOARD_PRESETS,
  createSmartHomeLauncherBundle,
} from './smart-home-launcher-template.ts';
import type {
  ExportTargetBoardId,
  JsonUiPackageBundle,
  StudioSidecarMeta,
} from './types.ts';

export interface StarterTemplatePreset {
  id: string;
  name: string;
  badge: string;
  resolutionLabel: string;
  description: string;
  highlights: string[];
  defaultTargetBoard?: ExportTargetBoardId;
  create: () => { bundle: JsonUiPackageBundle; meta: StudioSidecarMeta };
}

function createBlankStarterBundle(): { bundle: JsonUiPackageBundle; meta: StudioSidecarMeta } {
  const files: Record<string, unknown> = {
    'root.json': {
      version: '0.1.1',
      assets: ['constants/default.json', 'screens/home.json', 'flows/main.json'],
    },
    'constants/default.json': {
      type: 'constant',
      data: {
        colors: {
          bgCanvas: '#090E17',
          surfaceCard: '#121B2B',
          borderSubtle: '#263654',
          accentCyan: '#38BDF8',
          textPrimary: '#F8FAFC',
          textSecondary: '#94A3B8',
        },
      },
    },
    'screens/home.json': {
      type: 'viewScreen',
      id: 'home',
      style: {
        bgColor: '${constant.colors.bgCanvas}',
        padding: '20dp',
      },
      layout: { type: 'none' },
      placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
      children: [
        {
          type: 'container',
          id: 'welcome_card',
          style: {
            bgColor: '${constant.colors.surfaceCard}',
            borderColor: '${constant.colors.borderSubtle}',
            borderWidth: '1dp',
            radius: '18dp',
            padding: '18dp',
          },
          layout: {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'spaceBetween',
            crossAlign: 'start',
            gap: '12dp',
          },
          placement: {
            mode: 'absolute',
            x: '32dp',
            y: '100dp',
            width: '376dp',
            height: '236dp',
          },
          children: [
            {
              type: 'label',
              id: 'title_lbl',
              labelProps: { text: '我的第一个界面' },
              style: {
                font: '${font.zh_CN}',
                fontSize: 22,
                textColor: '${constant.colors.textPrimary}',
              },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
            {
              type: 'label',
              id: 'hint_lbl',
              labelProps: { text: '双击这里改文字，或从上方工具栏继续添加控件' },
              style: {
                font: '${font.zh_CN}',
                fontSize: 13,
                textColor: '${constant.colors.textSecondary}',
              },
              placement: { mode: 'flow', width: 'match', height: 'wrap' },
            },
            {
              type: 'button',
              id: 'start_btn',
              style: {
                bgColor: '#0284C7',
                borderColor: '#38BDF8',
                borderWidth: '1dp',
                radius: '10dp',
                paddingLeft: '16dp',
                paddingRight: '16dp',
                paddingTop: '10dp',
                paddingBottom: '10dp',
              },
              stateStyles: {
                pressed: { bgColor: '#0369A1' },
              },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'center',
                crossAlign: 'center',
              },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              events: [{ type: 'clicked', action: 'start_btn_clicked' }],
              children: [
                {
                  type: 'label',
                  id: 'start_btn_lbl',
                  labelProps: { text: '开始体验' },
                  style: {
                    font: '${font.zh_CN}',
                    fontSize: 14,
                    textColor: '#F8FAFC',
                  },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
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
      screens: ['home'],
      initial: 'home',
      transitions: [],
    },
  };

  return {
    bundle: { files },
    meta: {
      schemaVersion: '0.1.0',
      canvasResolution: { width: 480, height: 480, density: 1 },
      screenShape: 'rect',
      viewport: { panX: 0, panY: 0, zoom: 1 },
      guides: [],
      nodes: {
        '/home': { displayName: '主页' },
        '/home/welcome_card': { displayName: '欢迎卡片' },
        '/home/welcome_card/start_btn': { displayName: '示例按钮' },
      },
    },
  };
}

function createSmartWatchCircleBundle(): { bundle: JsonUiPackageBundle; meta: StudioSidecarMeta } {
  const files: Record<string, unknown> = {
    'root.json': {
      version: '0.1.1',
      assets: [
        'constants/default.json',
        'screens/watch_face.json',
        'screens/watch_controls.json',
        'flows/main.json',
      ],
    },
    'constants/default.json': {
      type: 'constant',
      data: {
        colors: {
          bgCanvas: '#050810',
          surfaceCard: '#111A2C',
          accentCyan: '#38BDF8',
          accentRose: '#F43F5E',
          accentEmerald: '#34D399',
          textPrimary: '#F8FAFC',
          textSecondary: '#94A3B8',
        },
      },
    },
    'screens/watch_face.json': {
      type: 'viewScreen',
      id: 'watch_face',
      style: {
        bgColor: '${constant.colors.bgCanvas}',
        padding: '0dp',
      },
      layout: { type: 'none' },
      placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
      children: [
        {
          type: 'arc',
          id: 'activity_ring',
          rangeProps: { min: 0, max: 100, value: 78, step: 1 },
          style: {
            arcColor: '#1E293B',
            arcWidth: '16dp',
            arcRounded: true,
          },
          partStyles: {
            indicator: {
              style: {
                arcColor: '#38BDF8',
                arcGradientColor: '#34D399',
                arcWidth: '16dp',
                arcRounded: true,
                arcGradientSegments: 16,
              },
            },
            knob: {
              style: {
                bgColor: '#F8FAFC',
                radius: '10dp',
                padding: '3dp',
              },
            },
          },
          placement: { mode: 'absolute', x: '24dp', y: '24dp', width: '432dp', height: '432dp' },
          bindings: { 'rangeProps.value': 'goalPercent' },
        },
        {
          type: 'label',
          id: 'date_lbl',
          labelProps: { text: '11月17日 周二' },
          style: {
            font: '${font.zh_CN}',
            fontSize: 15,
            textColor: '${constant.colors.textSecondary}',
            textAlign: 'center',
          },
          placement: { mode: 'absolute', x: '130dp', y: '92dp', width: '220dp', height: '24dp' },
        },
        {
          type: 'label',
          id: 'clock_lbl',
          labelProps: { text: '17:45' },
          style: {
            font: '${font.default}',
            fontSize: 48,
            textColor: '${constant.colors.textPrimary}',
            textAlign: 'center',
          },
          placement: { mode: 'absolute', x: '110dp', y: '128dp', width: '260dp', height: '66dp' },
          bindings: { 'labelProps.text': 'clockText' },
        },
        {
          type: 'container',
          id: 'metrics_pill_row',
          style: {
            padding: '0dp',
          },
          layout: {
            type: 'flex',
            flexFlow: 'row',
            mainAlign: 'center',
            crossAlign: 'center',
            gap: '14dp',
          },
          placement: { mode: 'absolute', x: '84dp', y: '224dp', width: '312dp', height: '82dp' },
          children: [
            {
              type: 'container',
              id: 'hr_card',
              style: {
                bgColor: '${constant.colors.surfaceCard}',
                borderColor: '#334155',
                borderWidth: '1dp',
                radius: '16dp',
                padding: '10dp',
              },
              layout: {
                type: 'flex',
                flexFlow: 'column',
                mainAlign: 'center',
                crossAlign: 'center',
                gap: '4dp',
              },
              placement: { mode: 'flow', width: 'match', height: 'match', flexGrow: 1 },
              children: [
                {
                  type: 'label',
                  id: 'hr_title',
                  labelProps: { text: '心率 BPM' },
                  style: { font: '${font.zh_CN}', fontSize: 12, textColor: '#FDA4AF' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'label',
                  id: 'hr_val',
                  labelProps: { text: '76' },
                  style: { font: '${font.default}', fontSize: 22, textColor: '#F8FAFC' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  bindings: { 'labelProps.text': 'heartRate' },
                },
              ],
            },
            {
              type: 'container',
              id: 'steps_card',
              style: {
                bgColor: '${constant.colors.surfaceCard}',
                borderColor: '#334155',
                borderWidth: '1dp',
                radius: '16dp',
                padding: '10dp',
              },
              layout: {
                type: 'flex',
                flexFlow: 'column',
                mainAlign: 'center',
                crossAlign: 'center',
                gap: '4dp',
              },
              placement: { mode: 'flow', width: 'match', height: 'match', flexGrow: 1 },
              children: [
                {
                  type: 'label',
                  id: 'steps_title',
                  labelProps: { text: '今日步数' },
                  style: { font: '${font.zh_CN}', fontSize: 12, textColor: '#6EE7B7' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'label',
                  id: 'steps_val',
                  labelProps: { text: '7,840' },
                  style: { font: '${font.default}', fontSize: 22, textColor: '#F8FAFC' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                  bindings: { 'labelProps.text': 'stepsCount' },
                },
              ],
            },
          ],
        },
        {
          type: 'button',
          id: 'quick_ctrl_btn',
          style: {
            bgColor: '#0284C7',
            borderColor: '#38BDF8',
            borderWidth: '1dp',
            radius: '20dp',
            paddingLeft: '18dp',
            paddingRight: '18dp',
          },
          stateStyles: {
            pressed: { bgColor: '#0369A1' },
          },
          layout: {
            type: 'flex',
            flexFlow: 'row',
            mainAlign: 'center',
            crossAlign: 'center',
          },
          placement: { mode: 'absolute', x: '154dp', y: '338dp', width: '172dp', height: '42dp' },
          events: [{ type: 'clicked', action: 'open_watch_controls' }],
          children: [
            {
              type: 'label',
              id: 'quick_ctrl_lbl',
              labelProps: { text: '快捷设置' },
              style: { font: '${font.zh_CN}', fontSize: 14, textColor: '#F8FAFC' },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
          ],
        },
      ],
    },
    'screens/watch_controls.json': {
      type: 'viewScreen',
      id: 'watch_controls',
      mountMode: 'dynamic',
      style: {
        bgColor: '${constant.colors.bgCanvas}',
        padding: '48dp',
      },
      layout: {
        type: 'flex',
        flexFlow: 'column',
        mainAlign: 'spaceBetween',
        crossAlign: 'stretch',
        gap: '12dp',
      },
      placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
      children: [
        {
          type: 'label',
          id: 'ctrl_title',
          labelProps: { text: '手表快捷中心' },
          style: {
            font: '${font.zh_CN}',
            fontSize: 18,
            textColor: '#F8FAFC',
            textAlign: 'center',
          },
          placement: { mode: 'flow', width: 'match', height: 'wrap' },
        },
        {
          type: 'container',
          id: 'brightness_card',
          style: {
            bgColor: '${constant.colors.surfaceCard}',
            radius: '14dp',
            padding: '12dp',
          },
          layout: {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'start',
            crossAlign: 'stretch',
            gap: '8dp',
          },
          placement: { mode: 'flow', width: 'match', height: 'wrap' },
          children: [
            {
              type: 'label',
              id: 'bright_lbl',
              labelProps: { text: '屏幕亮度' },
              style: { font: '${font.zh_CN}', fontSize: 13, textColor: '#94A3B8' },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
            {
              type: 'slider',
              id: 'bright_slider',
              rangeProps: { min: 10, max: 100, value: 80, step: 5 },
              style: { bgColor: '#1E293B', radius: '6dp' },
              partStyles: {
                indicator: {
                  style: {
                    bgColor: '#38BDF8',
                    bgGradientColor: '#60A5FA',
                    bgGradientDirection: 'horizontal',
                    radius: '6dp',
                  },
                },
                knob: { style: { bgColor: '#F8FAFC', radius: '10dp', padding: '4dp' } },
              },
              placement: { mode: 'flow', width: 'match', height: '14dp' },
            },
          ],
        },
        {
          type: 'container',
          id: 'dnd_row',
          style: {
            bgColor: '${constant.colors.surfaceCard}',
            radius: '14dp',
            padding: '12dp',
          },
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
              id: 'dnd_lbl',
              labelProps: { text: '勿扰模式' },
              style: { font: '${font.zh_CN}', fontSize: 14, textColor: '#F8FAFC' },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
            {
              type: 'switch',
              id: 'dnd_switch',
              toggleProps: { checked: false },
              style: { bgColor: '#334155', radius: '14dp' },
              partStyles: {
                indicator: {
                  style: { bgColor: '#334155', radius: '14dp' },
                  stateStyles: { checked: { bgColor: '#34D399' } },
                },
                knob: { style: { bgColor: '#F8FAFC', radius: '12dp' } },
              },
              events: [{ type: 'valueChanged', action: 'dnd_switch_changed' }],
              placement: { mode: 'flow', width: '48dp', height: '26dp' },
            },
          ],
        },
        {
          type: 'button',
          id: 'back_watch_btn',
          style: {
            bgColor: '#1E293B',
            borderColor: '#475569',
            borderWidth: '1dp',
            radius: '18dp',
          },
          stateStyles: { pressed: { bgColor: '#334155' } },
          layout: {
            type: 'flex',
            flexFlow: 'row',
            mainAlign: 'center',
            crossAlign: 'center',
          },
          placement: { mode: 'flow', width: 'match', height: '40dp' },
          events: [{ type: 'clicked', action: 'back_to_watch_face' }],
          children: [
            {
              type: 'label',
              id: 'back_watch_lbl',
              labelProps: { text: '返回表盘' },
              style: { font: '${font.zh_CN}', fontSize: 14, textColor: '#E2E8F0' },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
          ],
        },
      ],
    },
    'flows/main.json': {
      type: 'screenFlow',
      id: 'main',
      screens: ['watch_face', 'watch_controls'],
      initial: 'watch_face',
      transitions: [
        { from: ['watch_face'], action: 'open_watch_controls', to: 'watch_controls' },
        { from: ['watch_controls'], action: 'back_to_watch_face', to: 'watch_face' },
      ],
    },
  };

  return {
    bundle: { files },
    meta: {
      schemaVersion: '0.1.0',
      canvasResolution: { width: 480, height: 480, density: 1 },
      screenShape: 'circle',
      viewport: { panX: 0, panY: 0, zoom: 1 },
      guides: [],
      nodes: {
        '/watch_face': { displayName: '圆屏表盘主页' },
        '/watch_face/activity_ring': { displayName: '运动圆环' },
        '/watch_face/clock_lbl': { displayName: '电子时钟' },
        '/watch_face/quick_ctrl_btn': { displayName: '设置入口按钮' },
        '/watch_controls': { displayName: '快捷控制页' },
      },
    },
  };
}

function createDesktopHubBundle(): { bundle: JsonUiPackageBundle; meta: StudioSidecarMeta } {
  const files: Record<string, unknown> = {
    'root.json': {
      version: '0.1.1',
      assets: [
        'constants/default.json',
        'screens/desktop_home.json',
        'screens/device_detail.json',
        'flows/main.json',
      ],
    },
    'constants/default.json': {
      type: 'constant',
      data: {
        colors: {
          bgCanvas: '#0B1120',
          surfaceCard: '#152036',
          borderSubtle: '#263754',
          accentCyan: '#38BDF8',
          accentAmber: '#FBBF24',
          textPrimary: '#F8FAFC',
          textSecondary: '#94A3B8',
        },
      },
    },
    'screens/desktop_home.json': {
      type: 'viewScreen',
      id: 'desktop_home',
      style: {
        bgColor: '${constant.colors.bgCanvas}',
        padding: '20dp',
      },
      layout: {
        type: 'flex',
        flexFlow: 'row',
        mainAlign: 'start',
        crossAlign: 'stretch',
        gap: '16dp',
      },
      placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
      children: [
        {
          type: 'container',
          id: 'left_sidebar',
          style: {
            bgColor: '${constant.colors.surfaceCard}',
            borderColor: '${constant.colors.borderSubtle}',
            borderWidth: '1dp',
            radius: '18dp',
            padding: '18dp',
          },
          layout: {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'spaceBetween',
            crossAlign: 'stretch',
            gap: '12dp',
          },
          placement: { mode: 'flow', width: '240dp', height: 'match' },
          children: [
            {
              type: 'container',
              id: 'clock_group',
              style: { padding: '0dp' },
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
                  id: 'home_time',
                  labelProps: { text: '17:45' },
                  style: { font: '${font.default}', fontSize: 38, textColor: '#F8FAFC' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'label',
                  id: 'home_weather',
                  labelProps: { text: '客厅 · 24.5°C 晴朗' },
                  style: {
                    font: '${font.zh_CN}',
                    fontSize: 13,
                    textColor: '${constant.colors.textSecondary}',
                  },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
              ],
            },
            {
              type: 'button',
              id: 'goto_detail_btn',
              style: {
                bgColor: '#0284C7',
                borderColor: '#38BDF8',
                borderWidth: '1dp',
                radius: '12dp',
              },
              stateStyles: { pressed: { bgColor: '#0369A1' } },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'center',
                crossAlign: 'center',
              },
              placement: { mode: 'flow', width: 'match', height: '42dp' },
              events: [{ type: 'clicked', action: 'open_device_detail' }],
              children: [
                {
                  type: 'label',
                  id: 'goto_detail_lbl',
                  labelProps: { text: '进入设备详情 →' },
                  style: { font: '${font.zh_CN}', fontSize: 14, textColor: '#F8FAFC' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
              ],
            },
          ],
        },
        {
          type: 'container',
          id: 'right_grid',
          style: { padding: '0dp' },
          layout: {
            type: 'grid',
            gridTemplateColumns: ['match', 'match'],
            gridTemplateRows: ['match', 'match'],
            gap: '14dp',
          },
          placement: { mode: 'flow', width: 'match', height: 'match', flexGrow: 1 },
          children: [
            {
              type: 'container',
              id: 'light_card',
              style: {
                bgColor: '${constant.colors.surfaceCard}',
                borderColor: '${constant.colors.borderSubtle}',
                borderWidth: '1dp',
                radius: '16dp',
                padding: '16dp',
              },
              layout: {
                type: 'flex',
                flexFlow: 'column',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '8dp',
              },
              placement: {
                mode: 'flow',
                gridColumn: 0,
                gridRow: 0,
                gridColumnSpan: 1,
                gridRowSpan: 1,
                alignSelf: 'stretch',
              },
              children: [
                {
                  type: 'label',
                  id: 'light_title',
                  labelProps: { text: '主灯照明' },
                  style: { font: '${font.zh_CN}', fontSize: 16, textColor: '#F8FAFC' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'switch',
                  id: 'light_switch',
                  toggleProps: { checked: true },
                  style: { bgColor: '#334155', radius: '14dp' },
                  partStyles: {
                    indicator: {
                      style: { bgColor: '#334155', radius: '14dp' },
                      stateStyles: { checked: { bgColor: '#FBBF24' } },
                    },
                    knob: { style: { bgColor: '#F8FAFC', radius: '12dp' } },
                  },
                  events: [{ type: 'valueChanged', action: 'light_switch_changed' }],
                  placement: { mode: 'flow', width: '52dp', height: '28dp' },
                },
              ],
            },
            {
              type: 'container',
              id: 'curtain_card',
              style: {
                bgColor: '${constant.colors.surfaceCard}',
                borderColor: '${constant.colors.borderSubtle}',
                borderWidth: '1dp',
                radius: '16dp',
                padding: '16dp',
              },
              layout: {
                type: 'flex',
                flexFlow: 'column',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '8dp',
              },
              placement: {
                mode: 'flow',
                gridColumn: 1,
                gridRow: 0,
                gridColumnSpan: 1,
                gridRowSpan: 1,
                alignSelf: 'stretch',
              },
              children: [
                {
                  type: 'label',
                  id: 'curtain_title',
                  labelProps: { text: '阳台窗帘开合' },
                  style: { font: '${font.zh_CN}', fontSize: 16, textColor: '#F8FAFC' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'slider',
                  id: 'curtain_slider',
                  rangeProps: { min: 0, max: 100, value: 65, step: 5 },
                  style: { bgColor: '#1E293B', radius: '6dp' },
                  partStyles: {
                    indicator: {
                      style: {
                        bgColor: '#38BDF8',
                        bgGradientColor: '#34D399',
                        bgGradientDirection: 'horizontal',
                        radius: '6dp',
                      },
                    },
                    knob: { style: { bgColor: '#F8FAFC', radius: '10dp', padding: '4dp' } },
                  },
                  placement: { mode: 'flow', width: 'match', height: '14dp' },
                },
              ],
            },
            {
              type: 'container',
              id: 'scene_banner',
              style: {
                bgColor: '#1A2742',
                borderColor: '#334B72',
                borderWidth: '1dp',
                radius: '16dp',
                padding: '16dp',
              },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'spaceBetween',
                crossAlign: 'center',
              },
              placement: {
                mode: 'flow',
                gridColumn: 0,
                gridRow: 1,
                gridColumnSpan: 2,
                gridRowSpan: 1,
                alignSelf: 'stretch',
              },
              children: [
                {
                  type: 'label',
                  id: 'scene_banner_title',
                  labelProps: { text: '观影模式 · 已就绪' },
                  style: { font: '${font.zh_CN}', fontSize: 18, textColor: '#F8FAFC' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
                {
                  type: 'label',
                  id: 'scene_banner_sub',
                  labelProps: { text: '灯光已自动调暗至 25%' },
                  style: { font: '${font.zh_CN}', fontSize: 13, textColor: '#94A3B8' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
              ],
            },
          ],
        },
      ],
    },
    'screens/device_detail.json': {
      type: 'viewScreen',
      id: 'device_detail',
      mountMode: 'dynamic',
      style: {
        bgColor: '${constant.colors.bgCanvas}',
        padding: '24dp',
      },
      layout: {
        type: 'flex',
        flexFlow: 'column',
        mainAlign: 'start',
        crossAlign: 'stretch',
        gap: '16dp',
      },
      placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
      children: [
        {
          type: 'container',
          id: 'detail_header',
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
              id: 'detail_title',
              labelProps: { text: '设备运行状态详情' },
              style: { font: '${font.zh_CN}', fontSize: 20, textColor: '#F8FAFC' },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
            {
              type: 'button',
              id: 'detail_back_btn',
              style: {
                bgColor: '#1E293B',
                borderColor: '#475569',
                borderWidth: '1dp',
                radius: '10dp',
                paddingLeft: '14dp',
                paddingRight: '14dp',
              },
              stateStyles: { pressed: { bgColor: '#334155' } },
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'center',
                crossAlign: 'center',
              },
              placement: { mode: 'flow', width: 'wrap', height: '38dp' },
              events: [{ type: 'clicked', action: 'back_desktop_home' }],
              children: [
                {
                  type: 'label',
                  id: 'detail_back_lbl',
                  labelProps: { text: '返回首页' },
                  style: { font: '${font.zh_CN}', fontSize: 13, textColor: '#E2E8F0' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
              ],
            },
          ],
        },
        {
          type: 'container',
          id: 'detail_body',
          style: {
            bgColor: '${constant.colors.surfaceCard}',
            borderColor: '${constant.colors.borderSubtle}',
            borderWidth: '1dp',
            radius: '16dp',
            padding: '20dp',
          },
          layout: {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'start',
            crossAlign: 'start',
            gap: '12dp',
          },
          placement: { mode: 'flow', width: 'match', height: 'match', flexGrow: 1 },
          children: [
            {
              type: 'label',
              id: 'detail_note',
              labelProps: { text: '所有设备连接正常 · Wi-Fi 信号强度 -42 dBm' },
              style: { font: '${font.zh_CN}', fontSize: 15, textColor: '#34D399' },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
            {
              type: 'progressBar',
              id: 'detail_progress',
              rangeProps: { min: 0, max: 100, value: 86, step: 1 },
              style: { bgColor: '#1E293B', radius: '6dp' },
              partStyles: {
                indicator: { style: { bgColor: '#34D399', radius: '6dp' } },
              },
              placement: { mode: 'flow', width: 'match', height: '14dp' },
            },
          ],
        },
      ],
    },
    'flows/main.json': {
      type: 'screenFlow',
      id: 'main',
      screens: ['desktop_home', 'device_detail'],
      initial: 'desktop_home',
      transitions: [
        { from: ['desktop_home'], action: 'open_device_detail', to: 'device_detail' },
        { from: ['device_detail'], action: 'back_desktop_home', to: 'desktop_home' },
      ],
    },
  };

  return {
    bundle: { files },
    meta: {
      schemaVersion: '0.1.0',
      canvasResolution: { width: 800, height: 480, density: 1 },
      screenShape: 'rect',
      viewport: { panX: 0, panY: 0, zoom: 1 },
      guides: [],
      nodes: {
        '/desktop_home': { displayName: '横屏首页' },
        '/device_detail': { displayName: '设备详情' },
      },
    },
  };
}

export const STARTER_TEMPLATES: StarterTemplatePreset[] = [
  {
    id: 'climate_hub',
    get name() {
      return tr('智能温控中控', 'Smart Climate Hub');
    },
    get badge() {
      return tr('默认示例', 'Default Sample');
    },
    get resolutionLabel() {
      return tr('480×480 方屏', '480×480 Square');
    },
    get description() {
      return tr(
        '包含多页面跳转、圆弧温度盘、复用卡片模板与交互动画，适合体验完整能力。',
        'Multi-screen flow with an arc thermostat dial, reusable card templates, and entrance animations for exploring full Studio capabilities.',
      );
    },
    get highlights() {
      return [
        tr('3 个页面 + 跳转流程', '3 screens + flow transitions'),
        tr('圆弧 / 滑条 / 开关', 'Arc / Slider / Switch'),
        tr('组件复用实例', 'Reusable component instances'),
      ];
    },
    create: createClimateHubBenchmarkBundle,
  },
  {
    id: 'blank_starter',
    get name() {
      return tr('空白自由画布', 'Blank Freeform Canvas');
    },
    get badge() {
      return tr('零门槛起步', 'Quick Start');
    },
    get resolutionLabel() {
      return tr('480×480 方屏', '480×480 Square');
    },
    get description() {
      return tr(
        '单页自由坐标布局，仅含一张欢迎卡片与示例按钮，适合从零搭建自己的界面。',
        'Single-screen freeform layout with one welcome card and a sample button—ideal for building your UI from scratch.',
      );
    },
    get highlights() {
      return [
        tr('直接拖放调整位置', 'Drag and drop freely'),
        tr('无嵌套概念负担', 'Minimal nesting overhead'),
        tr('双击即可改文字', 'Double-click to edit text'),
      ];
    },
    create: createBlankStarterBundle,
  },
  {
    id: 'smart_watch',
    get name() {
      return tr('圆形手表表盘', 'Circular Watch Face');
    },
    get badge() {
      return tr('圆屏适配', 'Round Display');
    },
    get resolutionLabel() {
      return tr('480×480 圆屏', '480×480 Round');
    },
    get description() {
      return tr(
        '带运动圆环、时钟、心率步数卡与独立快捷设置页的圆形表盘工程。',
        'Circular smartwatch project featuring an activity ring, digital clock, heart-rate/step cards, and a quick controls screen.',
      );
    },
    get highlights() {
      return [
        tr('圆形屏幕裁剪预览', 'Circular bezel mask preview'),
        tr('渐变圆弧进度环', 'Gradient arc progress ring'),
        tr('表盘 ↔ 快捷中心跳转', 'Watch face ↔ Quick controls flow'),
      ];
    },
    create: createSmartWatchCircleBundle,
  },
  {
    id: 'desktop_hub',
    get name() {
      return tr('横屏桌面中控', 'Landscape Desktop Hub');
    },
    get badge() {
      return tr('7寸屏 / P4', '7-inch / P4');
    },
    get resolutionLabel() {
      return tr('800×480 横屏', '800×480 Landscape');
    },
    get description() {
      return tr(
        '左栏时间状态 + 右侧 2×2 网格控制卡片，适合带屏中控或宽屏开发板。',
        'Left status sidebar paired with a 2×2 control card grid, tailored for smart panels and widescreen dev boards.',
      );
    },
    get highlights() {
      return [
        tr('800×480 横屏自适应', '800×480 landscape layout'),
        tr('网格跨列卡片布局', 'Multi-span Grid cards'),
        tr('双屏跳转流程', 'Two-screen navigation flow'),
      ];
    },
    create: createDesktopHubBundle,
  },
  {
    id: 'smart_home_launcher',
    get name() {
      return tr('智能家居中控 Launcher', 'Smart Home Launcher');
    },
    get badge() {
      return 'ESP32-P4 • 17 Cards';
    },
    get resolutionLabel() {
      return tr(
        `${SMART_HOME_BOARD_PRESETS.esp32_p4x_function_ev.width}×${SMART_HOME_BOARD_PRESETS.esp32_p4x_function_ev.height} 横屏`,
        `${SMART_HOME_BOARD_PRESETS.esp32_p4x_function_ev.width}×${SMART_HOME_BOARD_PRESETS.esp32_p4x_function_ev.height} Landscape`,
      );
    },
    get description() {
      return tr(
        '7 屏侧边导航 + 17 套产品化智能家居卡片模板（灯光/空调/窗帘/安防/门铃/家电/电池等），可直接对接 AOT jsonui_codegen 导出 ESP32-P4 固件。',
        '7-screen sidebar launcher with 17 productized smart home card templates (lights, climate, security, doorbell, appliances, battery, etc.), ready for AOT jsonui_codegen ESP32-P4 export.',
      );
    },
    get highlights() {
      return [
        tr('1024×600 ESP32-P4 桌面级布局', '1024×600 ESP32-P4 panel layout'),
        tr('17 套卡片模板 + 可拖拽进度条', '17 card templates + draggable progressBars'),
        tr('7 屏预热导航 + Wi-Fi 设置', '7 prewarmed screens + Wi-Fi settings'),
      ];
    },
    defaultTargetBoard: 'esp32_p4x_function_ev',
    create: () => createSmartHomeLauncherBundle({ board: 'esp32_p4x_function_ev' }),
  },
  {
    id: 'smart_home_launcher_s31',
    get name() {
      return tr('智能家居中控 Launcher（ESP32-S31）', 'Smart Home Launcher (ESP32-S31)');
    },
    get badge() {
      return 'ESP32-S31 • 17 Cards';
    },
    get resolutionLabel() {
      return tr(
        `${SMART_HOME_BOARD_PRESETS.esp32_s31_korvo1.width}×${SMART_HOME_BOARD_PRESETS.esp32_s31_korvo1.height} 横屏`,
        `${SMART_HOME_BOARD_PRESETS.esp32_s31_korvo1.width}×${SMART_HOME_BOARD_PRESETS.esp32_s31_korvo1.height} Landscape`,
      );
    },
    get description() {
      return tr(
        '基于同一套 7 屏 / 17 卡片模板按 800×480 等比自适应缩放，专为 ESP32-S31-Korvo-1 打造，可直接导出 AOT LVGL Native C 固件。',
        'Proportionally scaled 800×480 edition of the 7-screen / 17-card smart home launcher tailored for ESP32-S31-Korvo-1 AOT Native C export.',
      );
    },
    get highlights() {
      return [
        tr('800×480 ESP32-S31-Korvo-1 适配', '800×480 ESP32-S31-Korvo-1 layout'),
        tr('17 套卡片模板 + 可拖拽进度条', '17 card templates + draggable progressBars'),
        tr('7 屏预热导航 + Wi-Fi 设置', '7 prewarmed screens + Wi-Fi settings'),
      ];
    },
    defaultTargetBoard: 'esp32_s31_korvo1',
    create: () => createSmartHomeLauncherBundle({ board: 'esp32_s31_korvo1' }),
  },
];
