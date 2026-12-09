import { useSyncExternalStore } from 'react';

export type AccentThemeId = 'white' | 'arctic' | 'violet' | 'gold' | 'jade' | 'rose';

export interface AccentTheme {
  id: AccentThemeId;
  label: string;
  accent: string;
  ink: string;
}

export const ACCENT_THEMES: AccentTheme[] = [
  { id: 'white', label: 'White', accent: '#f5f5f5', ink: '#111111' },
  { id: 'arctic', label: 'Arctic Blue', accent: '#3185f5', ink: '#ffffff' },
  { id: 'violet', label: 'Violet', accent: '#9b5de5', ink: '#ffffff' },
  { id: 'gold', label: 'Gold', accent: '#e8a91c', ink: '#111111' },
  { id: 'jade', label: 'Jade', accent: '#22d37c', ink: '#062214' },
  { id: 'rose', label: 'Rose Gold', accent: '#ec70a9', ink: '#1a0610' },
];

export interface ThemeSettings {
  accent: AccentThemeId;
  amoled: boolean;
}

const STORAGE_KEY = 'nuvio-web.v1.theme';
const DEFAULT_SETTINGS: ThemeSettings = Object.freeze<ThemeSettings>({
  accent: 'white',
  amoled: false,
});
const THEMES_BY_ID = new Map<AccentThemeId, AccentTheme>(
  ACCENT_THEMES.map((theme) => [theme.id, theme]),
);

function readRawSettings(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function parseSettings(raw: string | null): ThemeSettings {
  if (!raw) return DEFAULT_SETTINGS;
  try {
    const parsed = JSON.parse(raw) as Partial<ThemeSettings>;
    const accent = THEMES_BY_ID.has(parsed.accent as AccentThemeId)
      ? (parsed.accent as AccentThemeId)
      : DEFAULT_SETTINGS.accent;
    return { accent, amoled: Boolean(parsed.amoled) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function settingsEqual(a: ThemeSettings, b: ThemeSettings): boolean {
  return a.accent === b.accent && a.amoled === b.amoled;
}

// Parsed settings are loaded at most once per distinct stored payload. The
// snapshot identity therefore stays stable until a real change replaces it,
// and initTheme() reuses the parse instead of re-reading/re-parsing storage.
let currentSettings: ThemeSettings | null = null;
let lastRawSettings: string | null = null;
const listeners = new Set<() => void>();

function ensureLoaded(): ThemeSettings {
  if (currentSettings) return currentSettings;
  const raw = readRawSettings();
  lastRawSettings = raw;
  currentSettings = Object.freeze(parseSettings(raw));
  return currentSettings;
}

let cachedThemeMeta: Element | null = null;

function getThemeMeta(): Element | null {
  if (cachedThemeMeta && cachedThemeMeta.isConnected) return cachedThemeMeta;
  cachedThemeMeta = document.querySelector('meta[name="theme-color"]');
  return cachedThemeMeta;
}

function applyToDocument(settings: ThemeSettings): void {
  if (typeof document === 'undefined') return;
  const theme = THEMES_BY_ID.get(settings.accent) ?? ACCENT_THEMES[0];
  const bg = settings.amoled ? '#000000' : '#0d0d0d';
  const surface = settings.amoled ? '#121212' : '#1a1a1a';
  const surface2 = settings.amoled ? '#1c1c1c' : '#242424';

  // Resolve the meta element before writing custom properties (no
  // read-after-write), and skip writes whose inline value already matches --
  // the pre-paint script in index.html usually applied them already.
  const meta = getThemeMeta();
  const style = document.documentElement.style;
  if (style.getPropertyValue('--color-bg') !== bg) {
    style.setProperty('--color-bg', bg);
  }
  if (style.getPropertyValue('--color-surface') !== surface) {
    style.setProperty('--color-surface', surface);
  }
  if (style.getPropertyValue('--color-surface-2') !== surface2) {
    style.setProperty('--color-surface-2', surface2);
  }
  if (style.getPropertyValue('--color-accent') !== theme.accent) {
    style.setProperty('--color-accent', theme.accent);
  }
  if (style.getPropertyValue('--color-accent-ink') !== theme.ink) {
    style.setProperty('--color-accent-ink', theme.ink);
  }
  if (meta && meta.getAttribute('content') !== bg) {
    meta.setAttribute('content', bg);
  }
}

function commit(next: ThemeSettings): void {
  if (settingsEqual(ensureLoaded(), next)) return;
  const frozen = Object.freeze(next);
  currentSettings = frozen;
  const raw = JSON.stringify(frozen);
  lastRawSettings = raw;
  try {
    localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    /* ignore storage errors */
  }
  applyToDocument(frozen);
  listeners.forEach((cb) => cb());
}

export function initTheme(): void {
  const raw = readRawSettings();
  if (currentSettings && raw === lastRawSettings) {
    applyToDocument(currentSettings);
    return;
  }
  const parsed = parseSettings(raw);
  lastRawSettings = raw;
  if (currentSettings && settingsEqual(currentSettings, parsed)) {
    applyToDocument(currentSettings);
    return;
  }
  currentSettings = Object.freeze(parsed);
  applyToDocument(currentSettings);
}

export function getThemeSettings(): ThemeSettings {
  return ensureLoaded();
}

export function setAccentTheme(id: AccentThemeId): void {
  const current = ensureLoaded();
  if (current.accent === id) return;
  commit({ ...current, accent: id });
}

export function setAmoledMode(enabled: boolean): void {
  const current = ensureLoaded();
  if (current.amoled === enabled) return;
  commit({ ...current, amoled: enabled });
}

export function subscribeTheme(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useThemeSettings(): ThemeSettings {
  return useSyncExternalStore(subscribeTheme, getThemeSettings, getThemeSettings);
}
