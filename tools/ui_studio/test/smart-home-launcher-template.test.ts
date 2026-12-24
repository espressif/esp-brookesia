import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { diagnoseBundleCompatibility } from '../src/ir/bundle-ops.ts';
import { bundleToArchiveEntries } from '../src/ir/package-archive.ts';
import {
  SMART_HOME_BOARD_PRESETS,
  createSmartHomeLauncherBundle,
} from '../src/ir/smart-home-launcher-template.ts';
import { STARTER_TEMPLATES } from '../src/ir/starter-templates.ts';

function collectProgressBars(node: unknown, out: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectProgressBars(item, out);
    return out;
  }
  const obj = node as Record<string, unknown>;
  if (obj.type === 'progressBar' || obj.type === 'ProgressBar' || obj.type === 'bar') {
    out.push(obj);
  }
  for (const val of Object.values(obj)) {
    collectProgressBars(val, out);
  }
  return out;
}

describe('Smart Home Launcher multi-board template', () => {
  it('generates 1024x600 ESP32-P4 layout with 7 prewarmed screens and 17 card templates', () => {
    const { bundle, meta } = createSmartHomeLauncherBundle({ board: 'esp32_p4x_function_ev' });
    expect(meta.canvasResolution).toEqual({ width: 1024, height: 600, density: 1 });
    expect(diagnoseBundleCompatibility(bundle)).toEqual([]);

    const root = bundle.files['root.json'] as {
      screens?: string[];
      templates?: string[];
    };
    const screenFiles = Object.keys(bundle.files).filter((k) => k.startsWith('screens/'));
    const templateFiles = Object.keys(bundle.files).filter((k) => k.startsWith('templates/'));
    expect(screenFiles).toHaveLength(7);
    expect(templateFiles).toHaveLength(17);

    // Every static screen must be marked prewarm: true in root.aot.json
    const aot = bundle.files['root.aot.json'] as {
      screens?: Record<string, { prewarm?: boolean }>;
    };
    expect(aot?.screens).toBeDefined();
    for (const file of screenFiles) {
      const sid = file.replace(/^screens\//, '').replace(/\.json$/, '');
      expect(aot.screens?.[sid]?.prewarm).toBe(true);
    }
    expect(root).toBeDefined();

    // Exported archives must include root.aot.json alongside root.json
    const runtimeEntries = bundleToArchiveEntries(bundle, meta, 'runtime-only');
    expect(runtimeEntries.some((e) => e.path === 'root.aot.json')).toBe(true);
    const fullEntries = bundleToArchiveEntries(bundle, meta, 'full-studio');
    expect(fullEntries.some((e) => e.path === 'runtime/root.aot.json')).toBe(true);
  });

  it('scales cleanly to 800x480 for ESP32-S31-Korvo-1 with valid dimensions and board badge', () => {
    const { bundle, meta } = createSmartHomeLauncherBundle({ board: 'esp32_s31_korvo1' });
    expect(meta.canvasResolution).toEqual({
      width: SMART_HOME_BOARD_PRESETS.esp32_s31_korvo1.width,
      height: SMART_HOME_BOARD_PRESETS.esp32_s31_korvo1.height,
      density: 1,
    });
    expect(diagnoseBundleCompatibility(bundle)).toEqual([]);

    const dash = JSON.stringify(bundle.files['screens/smart_home_dashboard.json']);
    const settings = JSON.stringify(bundle.files['screens/system_settings.json']);
    expect(dash).toContain('ESP32-S31 • Matter Local');
    expect(settings).toContain('ESP32-S31 • 800x480');
    expect(settings).not.toContain('ESP32-P4 • 1024x600');
  });

  it('marks all progressBar widgets with rangeProps.draggable=true and no top-level draggable', () => {
    const { bundle } = createSmartHomeLauncherBundle({ board: 'esp32_p4x_function_ev' });
    const bars = collectProgressBars(bundle.files);
    expect(bars.length).toBeGreaterThanOrEqual(7);
    for (const bar of bars) {
      expect('draggable' in bar).toBe(false);
      expect((bar.rangeProps as Record<string, unknown> | undefined)?.draggable).toBe(true);
    }
  });

  it('marks decorative container and line children inside buttons non-clickable so LVGL clicks reach parent button', () => {
    const { bundle } = createSmartHomeLauncherBundle({ board: 'esp32_p4x_function_ev' });
    const blocking: string[] = [];
    const walk = (node: unknown, inButton: boolean, file: string, path: string): void => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item, inButton, file, path);
        return;
      }
      const obj = node as Record<string, unknown>;
      const nextPath = typeof obj.id === 'string' ? `${path}/${obj.id}` : path;
      if (inButton && (obj.type === 'container' || obj.type === 'line')) {
        const cp = obj.commonProps as Record<string, unknown> | undefined;
        if (cp?.clickable !== false) {
          blocking.push(`${file}:${nextPath}`);
        }
      }
      const nextInButton = inButton || obj.type === 'button';
      for (const val of Object.values(obj)) {
        if (val && typeof val === 'object') walk(val, nextInButton, file, nextPath);
      }
    };
    for (const [file, doc] of Object.entries(bundle.files)) {
      if (file.startsWith('screens/') || file.startsWith('templates/')) {
        walk(doc, false, file, '');
      }
    }
    expect(blocking).toEqual([]);
  });

  it('styles switch indicator checked color via stateStyles.checked for Native C AOT parity', () => {
    const { bundle } = createSmartHomeLauncherBundle({ board: 'esp32_p4x_function_ev' });
    const switches: Array<Record<string, unknown>> = [];
    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item);
        return;
      }
      const obj = node as Record<string, unknown>;
      if (obj.type === 'switch') switches.push(obj);
      for (const val of Object.values(obj)) walk(val);
    };
    walk(bundle.files);
    expect(switches.length).toBeGreaterThanOrEqual(4);
    for (const sw of switches) {
      const indicator = (sw.partStyles as Record<string, Record<string, unknown>> | undefined)
        ?.indicator;
      const baseStyle = indicator?.style as Record<string, unknown> | undefined;
      const checkedStyle = (indicator?.stateStyles as Record<string, Record<string, unknown>> | undefined)
        ?.checked;
      expect(baseStyle?.bgColor).toBeUndefined();
      expect(typeof checkedStyle?.bgColor).toBe('string');
    }
  });

  it('keeps UI Studio WASM LVGL font, color depth, DPI, and backlight aligned with Native C AOT targets', () => {
    const wasmDir = path.resolve(__dirname, '../wasm');
    const lvConf = fs.readFileSync(path.join(wasmDir, 'lv_conf.h'), 'utf8');
    const cmake = fs.readFileSync(path.join(wasmDir, 'CMakeLists.txt'), 'utf8');
    const kernel = fs.readFileSync(path.join(wasmDir, 'studio_kernel.cpp'), 'utf8');

    expect(lvConf).toMatch(/#define\s+LV_COLOR_DEPTH\s+16\b/);
    expect(lvConf).toMatch(/#define\s+LV_DPI_DEF\s+60\b/);
    for (const size of [10, 12, 14, 16, 18, 20, 22, 24, 28, 32, 36]) {
      expect(lvConf).toMatch(new RegExp(`#define\\s+LV_FONT_MONTSERRAT_${size}\\s+1\\b`));
      expect(cmake).toContain(`CONFIG_LV_FONT_MONTSERRAT_${size}=1`);
    }
    expect(cmake).toContain('BROOKESIA_SERVICE_DISPLAY_BACKLIGHT_BRIGHTNESS_DEFAULT=100');
    expect(kernel).not.toContain('set_default_font_for_language');
    expect(kernel).not.toContain('system/fonts/index.json');
  });

  it('registers both ESP32-P4 and ESP32-S31 presets in STARTER_TEMPLATES', () => {
    const p4 = STARTER_TEMPLATES.find((t) => t.id === 'smart_home_launcher');
    const s31 = STARTER_TEMPLATES.find((t) => t.id === 'smart_home_launcher_s31');
    expect(p4?.defaultTargetBoard).toBe('esp32_p4x_function_ev');
    expect(s31?.defaultTargetBoard).toBe('esp32_s31_korvo1');
    expect(s31?.create().meta.projectName).toBe('Smart Home Launcher S31');
  });
});
