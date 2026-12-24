import type { JsonUiPackageBundle, StudioSidecarMeta } from './types.ts';

/**
 * Representative Complex UI Benchmark #1:
 * Smart Home Climate & Energy Hub (480x480 High-Density Embedded Display)
 *
 * Exercises:
 * - Multi-screen package (`climate_hub`, `scene_settings`) + `screenFlow`
 * - Reusable `viewTemplate` (`metric_tile`) with `templateRef` + `overrides`
 * - Nested Flex + Grid hybrid layout (`match`, `wrap`, `flexGrow`, `gap`)
 * - Arc gauge with `partStyles.indicator` segmented gradient + rounded caps
 * - Interactive `slider` + `switch` with `stateStyles` (`pressed`, `checked`)
 * - Design tokens via `constants/default.json` (`${constant.colors.*}`, `${font.zh_CN}`)
 * - Data bindings (`bindings`) for zero-rebuild incremental updates
 */
export function createClimateHubBenchmarkBundle(): {
  bundle: JsonUiPackageBundle;
  meta: StudioSidecarMeta;
} {
  const files: Record<string, unknown> = {
    'root.json': {
      version: '0.1.1',
      assets: [
        'constants/default.json',
        'styles/hub.json',
        'templates/metric_tile.json',
        'screens/climate_hub.json',
        'screens/freeform_canvas.json',
        'screens/scene_settings.json',
        'flows/main.json',
      ],
    },
    'constants/default.json': {
      type: 'constant',
      data: {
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
        radii: {
          card: '18dp',
          pill: '12dp',
        },
      },
    },
    'styles/hub.json': {
      type: 'styleSet',
      styles: {
        'hub.card': {
          bgColor: '${constant.colors.surfaceCard}',
          borderColor: '${constant.colors.borderSubtle}',
          borderWidth: '1dp',
          radius: '${constant.radii.card}',
          padding: '14dp',
        },
        'hub.pillButton': {
          bgColor: '${constant.colors.surfaceElevated}',
          borderColor: '${constant.colors.borderSubtle}',
          borderWidth: '1dp',
          radius: '${constant.radii.pill}',
          paddingLeft: '14dp',
          paddingRight: '14dp',
          paddingTop: '8dp',
          paddingBottom: '8dp',
          stateStyles: {
            pressed: {
              bgColor: '#2563EB',
              borderColor: '#60A5FA',
            },
            checked: {
              bgColor: '#0284C7',
              borderColor: '#38BDF8',
            },
          },
        },
      },
    },
    'templates/metric_tile.json': {
      type: 'viewTemplate',
      id: 'metric_tile',
      node: {
        type: 'container',
        styleRefs: ['hub.card'],
        layout: {
          type: 'flex',
          flexFlow: 'column',
          mainAlign: 'spaceBetween',
          crossAlign: 'start',
          gap: '6dp',
        },
        placement: {
          mode: 'flow',
          width: 'match',
          height: '86dp',
          flexGrow: 1,
        },
        children: [
          {
            type: 'label',
            id: 'caption',
            labelProps: { text: '指标' },
            style: {
              font: '${font.zh_CN}',
              fontSize: 14,
              textColor: '${constant.colors.textSecondary}',
            },
            placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
          },
          {
            type: 'label',
            id: 'value',
            labelProps: { text: '--' },
            style: {
              font: '${font.zh_CN}',
              fontSize: 22,
              textColor: '${constant.colors.textPrimary}',
            },
            placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
          },
        ],
      },
    },
    'screens/climate_hub.json': {
      type: 'viewScreen',
      id: 'climate_hub',
      style: {
        bgColor: '${constant.colors.bgCanvas}',
        padding: '16dp',
      },
      layout: {
        type: 'flex',
        flexFlow: 'column',
        mainAlign: 'start',
        crossAlign: 'stretch',
        gap: '12dp',
      },
      placement: {
        mode: 'absolute',
        x: 0,
        y: 0,
        width: 'match',
        height: 'match',
      },
      children: [
        {
          type: 'container',
          id: 'top_bar',
          layout: {
            type: 'flex',
            flexFlow: 'row',
            mainAlign: 'spaceBetween',
            crossAlign: 'center',
            gap: '8dp',
          },
          placement: {
            mode: 'flow',
            width: 'match',
            height: '40dp',
          },
          children: [
            {
              type: 'container',
              id: 'room_title_group',
              layout: {
                type: 'flex',
                flexFlow: 'column',
                mainAlign: 'center',
                crossAlign: 'start',
                gap: '2dp',
              },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
              children: [
                {
                  type: 'label',
                  id: 'room_name',
                  labelProps: { text: '客厅 · 智能温控中枢' },
                  bindings: { 'labelProps.text': 'roomTitle' },
                  style: {
                    font: '${font.zh_CN}',
                    fontSize: 18,
                    textColor: '${constant.colors.textPrimary}',
                  },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
              ],
            },
            {
              type: 'button',
              id: 'scene_nav_btn',
              styleRefs: ['hub.pillButton'],
              layout: {
                type: 'flex',
                flexFlow: 'row',
                mainAlign: 'center',
                crossAlign: 'center',
              },
              placement: { mode: 'flow', width: 'wrap', height: '34dp' },
              events: [{ type: 'clicked', action: 'open_scenes' }],
              children: [
                {
                  type: 'label',
                  id: 'scene_nav_label',
                  labelProps: { text: '场景设置' },
                  style: {
                    font: '${font.zh_CN}',
                    fontSize: 14,
                    textColor: '${constant.colors.accentCyan}',
                  },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
              ],
            },
          ],
        },
        {
          type: 'container',
          id: 'hero_climate_card',
          styleRefs: ['hub.card'],
          style: {
            bgGradientColor: '#16243B',
            bgGradientDirection: 'vertical',
            shadowWidth: '18dp',
            shadowOffsetY: '6dp',
            shadowColor: '#020617',
          },
          layout: {
            type: 'flex',
            flexFlow: 'row',
            mainAlign: 'spaceBetween',
            crossAlign: 'center',
            gap: '14dp',
          },
          placement: {
            mode: 'flow',
            width: 'match',
            height: '196dp',
          },
          children: [
            {
              type: 'container',
              id: 'dial_wrapper',
              layout: { type: 'none' },
              placement: {
                mode: 'flow',
                width: '164dp',
                height: '164dp',
              },
              children: [
                {
                  type: 'arc',
                  id: 'temp_arc',
                  rangeProps: { min: 16, max: 30, value: 23 },
                  bindings: { 'rangeProps.value': 'targetTemp' },
                  style: {
                    arcColor: '#1E293B',
                    arcWidth: '12dp',
                    arcRounded: true,
                  },
                  partStyles: {
                    indicator: {
                      style: {
                        arcColor: '#38BDF8',
                        arcGradientColor: '#34D399',
                        arcWidth: '12dp',
                        arcRounded: true,
                        arcGradientSegments: 48,
                      },
                    },
                    knob: {
                      style: {
                        bgColor: '#F8FAFC',
                        radius: '10dp',
                      },
                    },
                  },
                  placement: {
                    mode: 'relative',
                    align: 'center',
                    width: '152dp',
                    height: '152dp',
                  },
                },
                {
                  type: 'container',
                  id: 'dial_readout',
                  layout: {
                    type: 'flex',
                    flexFlow: 'column',
                    mainAlign: 'center',
                    crossAlign: 'center',
                    gap: '2dp',
                  },
                  placement: {
                    mode: 'relative',
                    align: 'center',
                    width: 'wrap',
                    height: 'wrap',
                  },
                  children: [
                    {
                      type: 'label',
                      id: 'temp_value_label',
                      labelProps: { text: '23.5°C' },
                      bindings: { 'labelProps.text': 'targetTempText' },
                      style: {
                        font: '${font.zh_CN}',
                        fontSize: 26,
                        textColor: '${constant.colors.textPrimary}',
                      },
                      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                    },
                    {
                      type: 'label',
                      id: 'temp_mode_sub',
                      labelProps: { text: 'AI 恒温制冷中' },
                      style: {
                        font: '${font.zh_CN}',
                        fontSize: 12,
                        textColor: '${constant.colors.accentEmerald}',
                      },
                      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                    },
                  ],
                },
              ],
            },
            {
              type: 'container',
              id: 'climate_controls_col',
              layout: {
                type: 'flex',
                flexFlow: 'column',
                mainAlign: 'spaceBetween',
                crossAlign: 'stretch',
                gap: '10dp',
              },
              placement: {
                mode: 'flow',
                width: 'match',
                height: '164dp',
                flexGrow: 1,
              },
              children: [
                {
                  type: 'container',
                  id: 'eco_switch_row',
                  style: {
                    bgColor: '${constant.colors.surfaceElevated}',
                    radius: '12dp',
                    padding: '10dp',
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
                      id: 'eco_label',
                      labelProps: { text: '节能静音' },
                      style: {
                        font: '${font.zh_CN}',
                        fontSize: 14,
                        textColor: '${constant.colors.textPrimary}',
                      },
                      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                    },
                    {
                      type: 'switch',
                      id: 'eco_toggle',
                      toggleProps: { checked: true },
                      partStyles: {
                        indicator: {
                          stateStyles: {
                            checked: { bgColor: '#34D399' },
                          },
                        },
                      },
                      placement: { mode: 'flow', width: '46dp', height: '26dp' },
                    },
                  ],
                },
                {
                  type: 'container',
                  id: 'fan_slider_box',
                  style: {
                    bgColor: '${constant.colors.surfaceElevated}',
                    radius: '12dp',
                    padding: '10dp',
                  },
                  layout: {
                    type: 'flex',
                    flexFlow: 'column',
                    mainAlign: 'spaceBetween',
                    crossAlign: 'stretch',
                    gap: '8dp',
                  },
                  placement: { mode: 'flow', width: 'match', height: '98dp', flexGrow: 1 },
                  children: [
                    {
                      type: 'label',
                      id: 'fan_title',
                      labelProps: { text: '新风风速 · 68%' },
                      style: {
                        font: '${font.zh_CN}',
                        fontSize: 14,
                        textColor: '${constant.colors.textSecondary}',
                      },
                      placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                    },
                    {
                      type: 'slider',
                      id: 'fan_slider',
                      rangeProps: { min: 0, max: 100, value: 68 },
                      style: {
                        bgColor: '#0F172A',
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
                      placement: { mode: 'flow', width: 'match', height: '14dp' },
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'container',
          id: 'metrics_row',
          layout: {
            type: 'flex',
            flexFlow: 'row',
            mainAlign: 'spaceBetween',
            crossAlign: 'stretch',
            gap: '10dp',
          },
          placement: {
            mode: 'flow',
            width: 'match',
            height: '88dp',
          },
          children: [
            {
              type: 'templateRef',
              id: 'humidity_tile',
              templateId: 'metric_tile',
              overrides: {
                caption: { labelProps: { text: '室内湿度' } },
                value: {
                  labelProps: { text: '48%' },
                  style: { textColor: '#38BDF8' },
                },
              },
            },
            {
              type: 'templateRef',
              id: 'aqi_tile',
              templateId: 'metric_tile',
              overrides: {
                caption: { labelProps: { text: 'PM2.5 空气' } },
                value: {
                  labelProps: { text: '12 优' },
                  style: { textColor: '#34D399' },
                },
              },
            },
            {
              type: 'templateRef',
              id: 'power_tile',
              templateId: 'metric_tile',
              overrides: {
                caption: { labelProps: { text: '实时功率' } },
                value: {
                  labelProps: { text: '0.64 kW' },
                  style: { textColor: '#FBBF24' },
                },
              },
            },
          ],
        },
        {
          type: 'container',
          id: 'mode_bar',
          styleRefs: ['hub.card'],
          style: {
            padding: '8dp',
          },
          layout: {
            type: 'flex',
            flexFlow: 'row',
            mainAlign: 'spaceBetween',
            crossAlign: 'center',
            gap: '8dp',
          },
          placement: {
            mode: 'flow',
            width: 'match',
            height: '58dp',
          },
          children: [
            {
              type: 'button',
              id: 'mode_comfort',
              styleRefs: ['hub.pillButton'],
              style: { bgColor: '#0284C7', borderColor: '#38BDF8' },
              layout: { type: 'flex', flexFlow: 'row', mainAlign: 'center', crossAlign: 'center' },
              placement: { mode: 'flow', width: 'match', height: '40dp', flexGrow: 1 },
              children: [
                {
                  type: 'label',
                  id: 'mode_comfort_lbl',
                  labelProps: { text: '舒适模式' },
                  style: { font: '${font.zh_CN}', fontSize: 14, textColor: '#F8FAFC' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
              ],
            },
            {
              type: 'button',
              id: 'mode_sleep',
              styleRefs: ['hub.pillButton'],
              layout: { type: 'flex', flexFlow: 'row', mainAlign: 'center', crossAlign: 'center' },
              placement: { mode: 'flow', width: 'match', height: '40dp', flexGrow: 1 },
              children: [
                {
                  type: 'label',
                  id: 'mode_sleep_lbl',
                  labelProps: { text: '夜间睡眠' },
                  style: { font: '${font.zh_CN}', fontSize: 14, textColor: '#94A3B8' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
              ],
            },
            {
              type: 'button',
              id: 'mode_away',
              styleRefs: ['hub.pillButton'],
              layout: { type: 'flex', flexFlow: 'row', mainAlign: 'center', crossAlign: 'center' },
              placement: { mode: 'flow', width: 'match', height: '40dp', flexGrow: 1 },
              children: [
                {
                  type: 'label',
                  id: 'mode_away_lbl',
                  labelProps: { text: '离家节能' },
                  style: { font: '${font.zh_CN}', fontSize: 14, textColor: '#94A3B8' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
              ],
            },
          ],
        },
      ],
    },
    'screens/scene_settings.json': {
      type: 'viewScreen',
      id: 'scene_settings',
      mountMode: 'dynamic',
      style: {
        bgColor: '${constant.colors.bgCanvas}',
        padding: '18dp',
      },
      layout: {
        type: 'flex',
        flexFlow: 'column',
        mainAlign: 'start',
        crossAlign: 'stretch',
        gap: '14dp',
      },
      placement: {
        mode: 'absolute',
        x: 0,
        y: 0,
        width: 'match',
        height: 'match',
      },
      children: [
        {
          type: 'container',
          id: 'settings_header',
          layout: {
            type: 'flex',
            flexFlow: 'row',
            mainAlign: 'spaceBetween',
            crossAlign: 'center',
          },
          placement: { mode: 'flow', width: 'match', height: '40dp' },
          children: [
            {
              type: 'label',
              id: 'settings_title',
              labelProps: { text: '多区域联动与显示预设' },
              style: {
                font: '${font.zh_CN}',
                fontSize: 18,
                textColor: '${constant.colors.textPrimary}',
              },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
            {
              type: 'button',
              id: 'back_hub_btn',
              styleRefs: ['hub.pillButton'],
              layout: { type: 'flex', flexFlow: 'row', mainAlign: 'center', crossAlign: 'center' },
              placement: { mode: 'flow', width: 'wrap', height: '34dp' },
              events: [{ type: 'clicked', action: 'back_hub' }],
              children: [
                {
                  type: 'label',
                  id: 'back_hub_lbl',
                  labelProps: { text: '返回主页' },
                  style: { font: '${font.zh_CN}', fontSize: 14, textColor: '#38BDF8' },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                },
              ],
            },
          ],
        },
        {
          type: 'container',
          id: 'zone_card_1',
          styleRefs: ['hub.card'],
          layout: {
            type: 'flex',
            flexFlow: 'row',
            mainAlign: 'spaceBetween',
            crossAlign: 'center',
          },
          placement: { mode: 'flow', width: 'match', height: '74dp' },
          children: [
            {
              type: 'label',
              id: 'zone_1_title',
              labelProps: { text: '主卧地暖夜间自动降频' },
              style: { font: '${font.zh_CN}', fontSize: 16, textColor: '#F8FAFC' },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
            {
              type: 'switch',
              id: 'zone_1_sw',
              toggleProps: { checked: true },
              placement: { mode: 'flow', width: '48dp', height: '26dp' },
            },
          ],
        },
        {
          type: 'container',
          id: 'zone_card_2',
          styleRefs: ['hub.card'],
          layout: {
            type: 'flex',
            flexFlow: 'row',
            mainAlign: 'spaceBetween',
            crossAlign: 'center',
          },
          placement: { mode: 'flow', width: 'match', height: '74dp' },
          children: [
            {
              type: 'label',
              id: 'zone_2_title',
              labelProps: { text: 'CO2 超标自动开启全热交换' },
              style: { font: '${font.zh_CN}', fontSize: 16, textColor: '#F8FAFC' },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
            {
              type: 'switch',
              id: 'zone_2_sw',
              toggleProps: { checked: true },
              placement: { mode: 'flow', width: '48dp', height: '26dp' },
            },
          ],
        },
      ],
    },
    'screens/freeform_canvas.json': {
      type: 'viewScreen',
      id: 'freeform_canvas',
      style: {
        bgColor: '${constant.colors.bgCanvas}',
        padding: '16dp',
      },
      layout: {
        type: 'none',
      },
      placement: {
        mode: 'absolute',
        x: 0,
        y: 0,
        width: 'match',
        height: 'match',
      },
      children: [
        {
          type: 'container',
          id: 'status_pill',
          styleRefs: ['hub.card'],
          style: {
            bgColor: '#16243B',
            padding: '10dp',
          },
          layout: {
            type: 'flex',
            flexFlow: 'row',
            mainAlign: 'spaceBetween',
            crossAlign: 'center',
          },
          placement: {
            mode: 'absolute',
            x: '16dp',
            y: '14dp',
            width: '416dp',
            height: '48dp',
          },
          children: [
            {
              type: 'label',
              id: 'freeform_heading',
              labelProps: { text: '自由画板 · 拖拽吸附与 8 向缩放实验区' },
              style: {
                font: '${font.zh_CN}',
                fontSize: 16,
                textColor: '${constant.colors.textPrimary}',
              },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
            {
              type: 'label',
              id: 'freeform_tag',
              labelProps: { text: 'FREE LAYOUT' },
              style: {
                font: '${font.zh_CN}',
                fontSize: 12,
                textColor: '${constant.colors.accentCyan}',
              },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
          ],
        },
        {
          type: 'container',
          id: 'thermo_widget',
          styleRefs: ['hub.card'],
          layout: {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'spaceBetween',
            crossAlign: 'start',
          },
          placement: {
            mode: 'absolute',
            x: '16dp',
            y: '82dp',
            width: '196dp',
            height: '168dp',
          },
          children: [
            {
              type: 'label',
              id: 'thermo_lbl',
              labelProps: { text: '主区温度卡片' },
              style: {
                font: '${font.zh_CN}',
                fontSize: 14,
                textColor: '${constant.colors.textSecondary}',
              },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
            {
              type: 'label',
              id: 'thermo_big',
              labelProps: { text: '24.0°C' },
              style: {
                font: '${font.zh_CN}',
                fontSize: 28,
                textColor: '${constant.colors.accentCyan}',
              },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
            {
              type: 'slider',
              id: 'thermo_slider',
              rangeProps: { min: 16, max: 30, value: 24 },
              partStyles: {
                indicator: { style: { bgColor: '#38BDF8' } },
              },
              placement: { mode: 'flow', width: 'match', height: '12dp' },
            },
          ],
        },
        {
          type: 'container',
          id: 'energy_widget',
          styleRefs: ['hub.card'],
          layout: {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'spaceBetween',
            crossAlign: 'start',
          },
          placement: {
            mode: 'absolute',
            x: '236dp',
            y: '82dp',
            width: '196dp',
            height: '168dp',
          },
          children: [
            {
              type: 'label',
              id: 'energy_lbl',
              labelProps: { text: '光伏储能监控' },
              style: {
                font: '${font.zh_CN}',
                fontSize: 14,
                textColor: '${constant.colors.textSecondary}',
              },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
            {
              type: 'label',
              id: 'energy_big',
              labelProps: { text: '86% 充盈' },
              style: {
                font: '${font.zh_CN}',
                fontSize: 24,
                textColor: '${constant.colors.accentEmerald}',
              },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
            {
              type: 'progressBar',
              id: 'energy_bar',
              rangeProps: { min: 0, max: 100, value: 86 },
              partStyles: {
                indicator: { style: { bgColor: '#34D399' } },
              },
              placement: { mode: 'flow', width: 'match', height: '12dp' },
            },
          ],
        },
        {
          type: 'container',
          id: 'quick_action_box',
          styleRefs: ['hub.card'],
          layout: {
            type: 'flex',
            flexFlow: 'row',
            mainAlign: 'spaceBetween',
            crossAlign: 'center',
          },
          placement: {
            mode: 'absolute',
            x: '16dp',
            y: '274dp',
            width: '268dp',
            height: '132dp',
          },
          children: [
            {
              type: 'label',
              id: 'qa_lbl',
              labelProps: { text: '拖拽边缘或角点测试智能吸附' },
              style: {
                font: '${font.zh_CN}',
                fontSize: 14,
                textColor: '${constant.colors.textPrimary}',
              },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
          ],
        },
        {
          type: 'button',
          id: 'boost_cta_btn',
          styleRefs: ['hub.pillButton'],
          style: {
            bgColor: '#0284C7',
            borderColor: '#38BDF8',
          },
          layout: {
            type: 'flex',
            flexFlow: 'column',
            mainAlign: 'center',
            crossAlign: 'center',
          },
          placement: {
            mode: 'absolute',
            x: '304dp',
            y: '274dp',
            width: '128dp',
            height: '132dp',
          },
          children: [
            {
              type: 'label',
              id: 'boost_cta_lbl',
              labelProps: { text: '强力速冷' },
              style: {
                font: '${font.zh_CN}',
                fontSize: 16,
                textColor: '#F8FAFC',
              },
              placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
            },
          ],
        },
      ],
    },
    'flows/main.json': {
      type: 'screenFlow',
      id: 'main',
      screens: ['climate_hub', 'freeform_canvas', 'scene_settings'],
      initial: 'climate_hub',
      transitions: [
        { from: ['climate_hub'], action: 'open_scenes', to: 'scene_settings' },
        { from: ['scene_settings'], action: 'back_hub', to: 'climate_hub' },
      ],
    },
  };

  const meta: StudioSidecarMeta = {
    schemaVersion: '0.1.0',
    canvasResolution: { width: 480, height: 480, density: 1 },
    viewport: { panX: 0, panY: 0, zoom: 1 },
    guides: [],
    nodes: {
      '/climate_hub/hero_climate_card': {
        displayName: '主温控仪表卡 (Hero Card)',
        notes: 'Maps 1:1 to LVGL container + arc + flex controls',
      },
      '/climate_hub/metrics_row': {
        displayName: '环境指标组 (3x templateRef)',
      },
    },
  };

  return { bundle: { files }, meta };
}
