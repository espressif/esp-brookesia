import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { startStudioStaticServer } from '../bin/brookesia-ui-studio.mjs';
import {
  getStudioLocale,
  normalizeStudioLocale,
  pickLocalized,
  setStudioLocale,
  STUDIO_LOCALE_STORAGE_KEY,
  toggleStudioLocale,
  tr,
} from '../src/i18n/index.ts';
import { STARTER_TEMPLATES } from '../src/ir/starter-templates.ts';
import { SEMANTIC_THEME_PRESETS } from '../src/ir/theme-presets.ts';
import { WIDGET_PALETTE } from '../src/ir/widget-catalog.ts';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const studioDist = path.resolve(__dirname, '../dist');
const CJK_RE = /[\u4e00-\u9fff]/;

afterEach(() => {
  setStudioLocale('zh-CN', { persist: false });
});

describe('UI Studio i18n core & catalogs', () => {
  it('normalizes browser locale tags and switches reactive getters', () => {
    expect(normalizeStudioLocale('zh')).toBe('zh-CN');
    expect(normalizeStudioLocale('zh-CN')).toBe('zh-CN');
    expect(normalizeStudioLocale('zh-TW')).toBe('zh-CN');
    expect(normalizeStudioLocale('en')).toBe('en');
    expect(normalizeStudioLocale('en-US')).toBe('en');
    expect(normalizeStudioLocale('ja-JP')).toBeNull();
    expect(normalizeStudioLocale('')).toBeNull();

    setStudioLocale('zh-CN', { persist: false });
    expect(getStudioLocale()).toBe('zh-CN');
    expect(tr('保存', 'Save')).toBe('保存');
    expect(pickLocalized({ zh: '中文', en: 'English' })).toBe('中文');

    expect(toggleStudioLocale()).toBe('en');
    expect(getStudioLocale()).toBe('en');
    expect(tr('保存', 'Save')).toBe('Save');
    expect(pickLocalized({ zh: '中文', en: 'English' })).toBe('English');
  });

  it('exposes clean English and Chinese metadata for widget palette, themes, and starter templates', () => {
    setStudioLocale('en', { persist: false });
    for (const widget of WIDGET_PALETTE) {
      expect(widget.label, `widget ${widget.presetId} label`).not.toMatch(CJK_RE);
      expect(widget.description, `widget ${widget.presetId} description`).not.toMatch(CJK_RE);
    }
    for (const theme of SEMANTIC_THEME_PRESETS) {
      expect(theme.name, `theme ${theme.id}`).not.toMatch(CJK_RE);
    }
    for (const tpl of STARTER_TEMPLATES) {
      expect(tpl.name, `template ${tpl.id} name`).not.toMatch(CJK_RE);
      expect(tpl.badge, `template ${tpl.id} badge`).not.toMatch(CJK_RE);
      expect(tpl.resolutionLabel, `template ${tpl.id} resolutionLabel`).not.toMatch(CJK_RE);
      expect(tpl.description, `template ${tpl.id} description`).not.toMatch(CJK_RE);
      for (const h of tpl.highlights) {
        expect(h, `template ${tpl.id} highlight`).not.toMatch(CJK_RE);
      }
    }

    setStudioLocale('zh-CN', { persist: false });
    expect(WIDGET_PALETTE.find((w) => w.presetId === 'container')?.label).toBe('容器');
    expect(SEMANTIC_THEME_PRESETS.find((t) => t.id === 'dark_cyan')?.name).toBe('海湾深蓝');
    expect(STARTER_TEMPLATES.find((t) => t.id === 'blank_starter')?.name).toMatch(CJK_RE);
  });
});

describe('UI Studio browser bilingual auto-detection and switching', () => {
  it(
    'auto-detects en-US and zh-CN browser locales, toggles cleanly, persists to localStorage, and renders zero CJK chrome in English',
    async () => {
      if (!fs.existsSync(path.join(studioDist, 'index.html'))) {
        return;
      }
      const { chromium } = require('playwright') as typeof import('playwright');
      const srv = await startStudioStaticServer({
        distDir: studioDist,
        host: '127.0.0.1',
        port: 0,
      });
      const browser = await chromium.launch();
      try {
        // 1. Browser locale = en-US -> defaults to English with zero CJK chrome
        const enPage = await browser.newPage({
          viewport: { width: 1520, height: 920 },
          locale: 'en-US',
        });
        await enPage.addInitScript(() => {
          localStorage.setItem('brookesia_ui_studio_start_chooser_dismissed', '1');
        });
        await enPage.goto(srv.url, { waitUntil: 'networkidle' });
        await enPage
          .getByTestId('studio-statusbar')
          .filter({ hasText: 'LVGL 9.5 Kernel Ready' })
          .waitFor({ timeout: 15000 });

        expect(await enPage.evaluate(() => document.documentElement.lang)).toBe('en');
        expect(await enPage.getByTestId('btn-open-starter-templates').innerText()).toContain(
          'Templates',
        );
        expect(await enPage.getByTestId('btn-open-export').innerText()).toContain('Export');
        expect(await enPage.getByTestId('btn-studio-locale').innerText()).toContain('中文');

        const collectUiChromeText = async (selector: string) =>
          enPage.locator(selector).evaluate((el) => el.textContent ?? '');

        const headerText = await enPage.locator('.studio-topbar').evaluate((el) => {
          const clone = el.cloneNode(true) as HTMLElement;
          clone.querySelector('[data-testid="btn-studio-locale"]')?.remove();
          return clone.textContent ?? '';
        });
        expect(headerText).not.toMatch(CJK_RE);

        const statusbarText = await collectUiChromeText('[data-testid="studio-statusbar"]');
        expect(statusbarText).not.toMatch(CJK_RE);

        // Check Widgets & Flows tabs in left sidebar (strip golden sample fixture button names)
        const stripSampleFixtureText = (text: string) =>
          text.replace(/场景设置|返回主页|智能温控中控/g, '');

        await enPage.getByTestId('left-tab-widgets').click();
        expect(stripSampleFixtureText(await collectUiChromeText('.side-panel.left'))).not.toMatch(
          CJK_RE,
        );
        await enPage.getByTestId('left-tab-flows').click();
        expect(stripSampleFixtureText(await collectUiChromeText('.side-panel.left'))).not.toMatch(
          CJK_RE,
        );

        // Check Design & Interaction tabs in right inspector (select screen root to avoid sample node text)
        await enPage.getByTestId('left-tab-layers').click();
        await enPage.getByTestId('layer-row-/climate_hub').click();
        expect(stripSampleFixtureText(await collectUiChromeText('.side-panel.right'))).not.toMatch(
          CJK_RE,
        );
        await enPage.getByTestId('right-tab-interaction').click();
        expect(stripSampleFixtureText(await collectUiChromeText('.side-panel.right'))).not.toMatch(
          CJK_RE,
        );

        // Check Theme popover, Import, Export, and Starter Templates modals in English
        await enPage.getByTestId('btn-toggle-theme-bar').click();
        expect(
          stripSampleFixtureText(await collectUiChromeText('[data-testid="semantic-theme-bar"]')),
        ).not.toMatch(CJK_RE);
        await enPage.keyboard.press('Escape');

        await enPage.getByTestId('btn-open-import').click();
        expect(stripSampleFixtureText(await collectUiChromeText('.modal-card'))).not.toMatch(
          CJK_RE,
        );
        await enPage.getByRole('button', { name: 'Cancel' }).click();

        await enPage.getByTestId('btn-open-export').click();
        expect(stripSampleFixtureText(await collectUiChromeText('.modal-card'))).not.toMatch(
          CJK_RE,
        );
        await enPage.getByRole('button', { name: 'Close' }).click();

        await enPage.getByTestId('btn-open-starter-templates').click();
        expect(
          stripSampleFixtureText(await collectUiChromeText('.starter-modal-card')),
        ).not.toMatch(CJK_RE);
        await enPage.keyboard.press('Escape');

        await enPage.close();

        // 2. Browser locale = zh-CN -> defaults to Chinese, toggles to English, persists across reload
        const zhPage = await browser.newPage({
          viewport: { width: 1520, height: 920 },
          locale: 'zh-CN',
        });
        await zhPage.addInitScript(() => {
          localStorage.setItem('brookesia_ui_studio_start_chooser_dismissed', '1');
        });
        await zhPage.goto(srv.url, { waitUntil: 'networkidle' });
        await zhPage
          .getByTestId('studio-statusbar')
          .filter({ hasText: 'LVGL 9.5 内核就绪' })
          .waitFor({ timeout: 15000 });

        expect(await zhPage.evaluate(() => document.documentElement.lang)).toBe('zh-CN');
        expect(await zhPage.getByTestId('btn-open-export').innerText()).toContain('导出');
        expect(await zhPage.getByTestId('btn-studio-locale').innerText()).toContain('EN');

        // Toggle to English live
        await zhPage.getByTestId('btn-studio-locale').click();
        expect(await zhPage.evaluate(() => document.documentElement.lang)).toBe('en');
        expect(await zhPage.getByTestId('btn-open-export').innerText()).toContain('Export');
        expect(
          await zhPage.evaluate((k) => localStorage.getItem(k), STUDIO_LOCALE_STORAGE_KEY),
        ).toBe('en');

        // Reload and verify English persisted
        await zhPage.reload({ waitUntil: 'networkidle' });
        await zhPage
          .getByTestId('studio-statusbar')
          .filter({ hasText: 'LVGL 9.5 Kernel Ready' })
          .waitFor({ timeout: 15000 });
        expect(await zhPage.evaluate(() => document.documentElement.lang)).toBe('en');
        expect(await zhPage.getByTestId('btn-open-export').innerText()).toContain('Export');

        // Toggle back to Chinese
        await zhPage.getByTestId('btn-studio-locale').click();
        expect(await zhPage.evaluate(() => document.documentElement.lang)).toBe('zh-CN');
        expect(await zhPage.getByTestId('btn-open-export').innerText()).toContain('导出');

        // Query param ?lang=en overrides zh-CN storage/browser
        await zhPage.goto(`${srv.url}?lang=en`, { waitUntil: 'networkidle' });
        await zhPage
          .getByTestId('studio-statusbar')
          .filter({ hasText: 'LVGL 9.5 Kernel Ready' })
          .waitFor({ timeout: 15000 });
        expect(await zhPage.evaluate(() => document.documentElement.lang)).toBe('en');

        await zhPage.close();
      } finally {
        await browser.close();
        srv.agentHub.closeAll();
        await new Promise<void>((resolve) => srv.server.close(() => resolve()));
      }
    },
    60_000,
  );
});
