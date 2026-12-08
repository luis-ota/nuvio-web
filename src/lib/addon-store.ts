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

let state: InstalledAddon[] = load();
const listeners = new Set<() => void>();

function commit(next: InstalledAddon[]): void {
  state = next;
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
  const rest = state.filter((a) => a.manifestUrl !== addon.manifestUrl);
  commit([addon, ...rest]);
}

export function removeAddon(manifestUrl: string): void {
  commit(state.filter((a) => a.manifestUrl !== manifestUrl));
}

export function setAddonEnabled(manifestUrl: string, enabled: boolean): void {
  commit(
    state.map((a) => (a.manifestUrl === manifestUrl ? { ...a, enabled } : a)),
  );
}

export function updateAddonManifest(manifestUrl: string, manifest: InstalledAddon['manifest']): void {
  commit(
    state.map((a) => (a.manifestUrl === manifestUrl ? { ...a, manifest } : a)),
  );
}

export function enabledAddons(): InstalledAddon[] {
  return state.filter((a) => a.enabled);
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
  commit([...addons]);
}

export function useAddons(): InstalledAddon[] {
  return useSyncExternalStore(subscribe, getAddons, getAddons);
}
