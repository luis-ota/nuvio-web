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
const DEFAULT_SETTINGS: ThemeSettings = { accent: 'white', amoled: false };

function loadSettings(): ThemeSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<ThemeSettings>;
    const validAccent = ACCENT_THEMES.some((t) => t.id === parsed.accent)
      ? (parsed.accent as AccentThemeId)
      : DEFAULT_SETTINGS.accent;
    return {
      accent: validAccent,
      amoled: Boolean(parsed.amoled),
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

let currentSettings: ThemeSettings = loadSettings();
const listeners = new Set<() => void>();

function applyToDocument(settings: ThemeSettings): void {
  if (typeof document === 'undefined') return;
  const theme =
    ACCENT_THEMES.find((t) => t.id === settings.accent) ?? ACCENT_THEMES[0];
  const bg = settings.amoled ? '#000000' : '#0d0d0d';
  const surface = settings.amoled ? '#121212' : '#1a1a1a';
  const surface2 = settings.amoled ? '#1c1c1c' : '#242424';

  const root = document.documentElement;
  root.style.setProperty('--color-bg', bg);
  root.style.setProperty('--color-surface', surface);
  root.style.setProperty('--color-surface-2', surface2);
  root.style.setProperty('--color-accent', theme.accent);
  root.style.setProperty('--color-accent-ink', theme.ink);

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', bg);
  }
}

function commit(next: ThemeSettings): void {
  currentSettings = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage errors */
  }
  applyToDocument(next);
  listeners.forEach((cb) => cb());
}

export function initTheme(): void {
  currentSettings = loadSettings();
  applyToDocument(currentSettings);
}

export function getThemeSettings(): ThemeSettings {
  return currentSettings;
}

export function setAccentTheme(id: AccentThemeId): void {
  if (currentSettings.accent === id) return;
  commit({ ...currentSettings, accent: id });
}

export function setAmoledMode(enabled: boolean): void {
  if (currentSettings.amoled === enabled) return;
  commit({ ...currentSettings, amoled: enabled });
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
