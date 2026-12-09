import { useSyncExternalStore } from 'react';
import type { InstalledAddon } from './types';

/* Installed-addon registry (localStorage, key nuvio-web.v1.addons).
   Manifest payloads are persisted so the home screen renders instantly;
   they are refreshed on demand in Settings. */

const KEY = 'nuvio-web.v1.addons';

function load(): InstalledAddon[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (a): a is InstalledAddon =>
        !!a &&
        typeof a === 'object' &&
        typeof (a as InstalledAddon).manifestUrl === 'string' &&
        typeof (a as InstalledAddon).manifest === 'object',
    );
  } catch {
    return [];
  }
}

// The manifest list is parsed exactly once (here, at module load) and kept
// in memory; reads never touch localStorage or JSON.parse again. Writes go
// through commit(), which is a no-op for unchanged lists, so no-op syncs or
// toggles neither rewrite storage nor notify subscribers.
let state: InstalledAddon[] = load();
const listeners = new Set<() => void>();
// Lazily rebuilt enabled-only view; invalidated (set to null) by commit().
// Treat the returned array as read-only: it is shared between callers.
let enabledCache: InstalledAddon[] | null = null;

function commit(next: InstalledAddon[]): void {
  if (next === state) return;
  state = next;
  enabledCache = null;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* keep in-memory state */
  }
  listeners.forEach((fn) => fn());
}

export function getAddons(): InstalledAddon[] {
  return state;
}

export function addAddon(addon: InstalledAddon): void {
  if (state[0] === addon) return;
  const rest = state.filter((a) => a.manifestUrl !== addon.manifestUrl);
  commit([addon, ...rest]);
}

export function removeAddon(manifestUrl: string): void {
  const next = state.filter((a) => a.manifestUrl !== manifestUrl);
  if (next.length === state.length) return;
  commit(next);
}

export function setAddonEnabled(manifestUrl: string, enabled: boolean): void {
  const existing = state.find((a) => a.manifestUrl === manifestUrl);
  if (!existing || existing.enabled === enabled) return;
  commit(state.map((a) => (a.manifestUrl === manifestUrl ? { ...a, enabled } : a)));
}

export function updateAddonManifest(manifestUrl: string, manifest: InstalledAddon['manifest']): void {
  const existing = state.find((a) => a.manifestUrl === manifestUrl);
  if (!existing || existing.manifest === manifest) return;
  commit(state.map((a) => (a.manifestUrl === manifestUrl ? { ...a, manifest } : a)));
}

export function enabledAddons(): InstalledAddon[] {
  if (enabledCache === null) {
    enabledCache = state.filter((a) => a.enabled);
  }
  return enabledCache;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Subscribe to any addon-list change (used by official-app sync). */
export function subscribeAddons(fn: () => void): () => void {
  return subscribe(fn);
}

/** Replaces the installed-addon list wholesale (used by sync merges). */
export function replaceAddons(addons: InstalledAddon[]): void {
  if (
    addons.length === state.length &&
    addons.every((a, i) => a === state[i])
  ) {
    return;
  }
  commit([...addons]);
}

export function useAddons(): InstalledAddon[] {
  return useSyncExternalStore(subscribe, getAddons, getAddons);
}
