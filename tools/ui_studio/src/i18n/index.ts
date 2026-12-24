import { useCallback, useSyncExternalStore } from 'react';

export type StudioLocale = 'zh-CN' | 'en';

export interface LocalizedText {
  zh: string;
  en: string;
}

export const STUDIO_LOCALE_STORAGE_KEY = 'brookesia-ui-studio:locale';

export function normalizeStudioLocale(raw: string | null | undefined): StudioLocale | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed === 'zh' || trimmed.startsWith('zh-') || trimmed.startsWith('zh_')) {
    return 'zh-CN';
  }
  if (trimmed === 'en' || trimmed.startsWith('en-') || trimmed.startsWith('en_')) {
    return 'en';
  }
  return null;
}

function readLocaleFromQuery(): StudioLocale | null {
  if (typeof window === 'undefined' || !window.location?.search) return null;
  try {
    const params = new URLSearchParams(window.location.search);
    return normalizeStudioLocale(params.get('lang'));
  } catch {
    return null;
  }
}

function readLocaleFromStorage(): StudioLocale | null {
  if (typeof window === 'undefined') return null;
  try {
    return normalizeStudioLocale(window.localStorage.getItem(STUDIO_LOCALE_STORAGE_KEY));
  } catch {
    return null;
  }
}

function readLocaleFromNavigator(): StudioLocale {
  if (typeof navigator === 'undefined') return 'zh-CN';
  const candidates: string[] = [];
  if (Array.isArray(navigator.languages)) {
    for (const lang of navigator.languages) {
      if (typeof lang === 'string' && lang.trim()) candidates.push(lang);
    }
  }
  if (typeof navigator.language === 'string' && navigator.language.trim()) {
    candidates.push(navigator.language);
  }
  const primary = candidates[0];
  if (!primary) return 'en';
  return normalizeStudioLocale(primary) === 'zh-CN' ? 'zh-CN' : 'en';
}

export function detectInitialLocale(): StudioLocale {
  if (typeof window === 'undefined') {
    return 'zh-CN';
  }
  return readLocaleFromQuery() ?? readLocaleFromStorage() ?? readLocaleFromNavigator();
}

let currentLocale: StudioLocale = detectInitialLocale();
const listeners = new Set<() => void>();

function syncDocumentLang(locale: StudioLocale): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

syncDocumentLang(currentLocale);

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STUDIO_LOCALE_STORAGE_KEY) return;
    const next = normalizeStudioLocale(event.newValue);
    if (next && next !== currentLocale) {
      currentLocale = next;
      syncDocumentLang(next);
      for (const listener of listeners) listener();
    }
  });
}

export function getStudioLocale(): StudioLocale {
  return currentLocale;
}

export function setStudioLocale(
  locale: StudioLocale,
  options?: { persist?: boolean },
): StudioLocale {
  const persist = options?.persist ?? true;
  if (persist && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STUDIO_LOCALE_STORAGE_KEY, locale);
    } catch {
      // Ignore storage quota or private browsing errors.
    }
  }
  if (currentLocale !== locale) {
    currentLocale = locale;
    syncDocumentLang(locale);
    for (const listener of listeners) listener();
  } else {
    syncDocumentLang(locale);
  }
  return currentLocale;
}

export function toggleStudioLocale(): StudioLocale {
  return setStudioLocale(currentLocale === 'zh-CN' ? 'en' : 'zh-CN');
}

export function subscribeStudioLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function tr(zh: string, en: string, locale?: StudioLocale): string {
  return (locale ?? currentLocale) === 'zh-CN' ? zh : en;
}

export function bi(zh: string, en: string): LocalizedText {
  return { zh, en };
}

export function biFrom(fn: (locale: StudioLocale) => string): LocalizedText {
  const prev = currentLocale;
  try {
    currentLocale = 'zh-CN';
    const zh = fn('zh-CN');
    currentLocale = 'en';
    const en = fn('en');
    return { zh, en };
  } finally {
    currentLocale = prev;
  }
}

export function pickLocalized(text: LocalizedText | string, locale?: StudioLocale): string {
  if (typeof text === 'string') return text;
  return (locale ?? currentLocale) === 'zh-CN' ? text.zh : text.en;
}

export function useStudioLocale(): StudioLocale {
  return useSyncExternalStore(subscribeStudioLocale, getStudioLocale, getStudioLocale);
}

export function useI18n() {
  const locale = useStudioLocale();
  const isZh = locale === 'zh-CN';
  const isEn = locale === 'en';
  const localize = useCallback(
    (zh: string, en: string) => (locale === 'zh-CN' ? zh : en),
    [locale],
  );
  const pick = useCallback(
    (text: LocalizedText | string) =>
      typeof text === 'string' ? text : locale === 'zh-CN' ? text.zh : text.en,
    [locale],
  );
  const setLocale = useCallback((next: StudioLocale) => setStudioLocale(next), []);
  const toggleLocale = useCallback(() => toggleStudioLocale(), []);
  return {
    locale,
    isZh,
    isEn,
    tr: localize,
    pick,
    setLocale,
    toggleLocale,
  };
}
