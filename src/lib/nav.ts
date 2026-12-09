import { useSyncExternalStore } from 'react';

/* Tiny hash router — reliable on any static host (no server rewrites
   needed), deep-linkable, and back-button friendly. See specs/13. */

export type Route =
  | { name: 'home' }
  | { name: 'discover'; catKey?: string }
  | { name: 'search'; query?: string }
  | { name: 'meta'; type: string; id: string }
  | { name: 'player' }
  | { name: 'library'; tab?: string }
  | { name: 'settings' };

const HOME_ROUTE: Route = Object.freeze<Route>({ name: 'home' });

function queryParam(raw: string, qIndex: number, key: string): string | undefined {
  if (qIndex === -1) return undefined;
  // Mirror the previous split('?') behavior: only the segment right after
  // the first '?' is treated as the query string.
  const query = raw.slice(qIndex + 1).split('?')[0] ?? '';
  return new URLSearchParams(query).get(key) ?? undefined;
}

export function parseHash(): Route {
  const raw = window.location.hash.replace(/^#/, '') || '/';
  const qIndex = raw.indexOf('?');
  const pathPart = qIndex === -1 ? raw : raw.slice(0, qIndex);
  // Percent-decoding is only needed when a segment actually contains '%'.
  const segments = pathPart.includes('%')
    ? pathPart.split('/').filter(Boolean).map(decodeURIComponent)
    : pathPart.split('/').filter(Boolean);
  const [head] = segments;

  if (segments.length === 0) return HOME_ROUTE;
  if (head === 'discover') {
    return { name: 'discover', catKey: queryParam(raw, qIndex, 'cat') };
  }
  if (head === 'search') {
    return { name: 'search', query: queryParam(raw, qIndex, 'q') };
  }
  if (head === 'library') {
    return { name: 'library', tab: queryParam(raw, qIndex, 'tab') };
  }
  if (head === 'settings') return { name: 'settings' };
  if (head === 'player') return { name: 'player' };
  if (head === 'meta' && segments.length >= 3) {
    return { name: 'meta', type: segments[1], id: segments.slice(2).join('/') };
  }
  return HOME_ROUTE;
}

export function navigate(path: string): void {
  const target = path.startsWith('/') ? path : `/${path}`;
  if (window.location.hash === `#${target}`) {
    window.scrollTo({ top: 0 });
    return;
  }
  window.location.hash = target;
}

export function metaPath(type: string, id: string): string {
  return `/meta/${encodeURIComponent(type)}/${encodeURIComponent(id)}`;
}

function routesEqual(a: Route, b: Route): boolean {
  if (a === b) return true;
  if (a.name !== b.name) return false;
  if (a.name === 'discover' && b.name === 'discover') return a.catKey === b.catKey;
  if (a.name === 'search' && b.name === 'search') return a.query === b.query;
  if (a.name === 'library' && b.name === 'library') return a.tab === b.tab;
  if (a.name === 'meta' && b.name === 'meta') return a.type === b.type && a.id === b.id;
  return true;
}

// Shared route store: a single hashchange listener serves every useRoute()
// subscriber, the parsed route is cached, and subscribers are only notified
// when the route semantically changes (same-hash and equal-route changes
// keep the previous snapshot identity and skip notifications entirely).
const routeListeners = new Set<() => void>();
let currentRoute: Route | null = null;
let currentHash: string | null = null;

function getRouteSnapshot(): Route {
  const hash = window.location.hash;
  if (currentRoute === null || hash !== currentHash) {
    currentHash = hash;
    const next = parseHash();
    currentRoute =
      currentRoute !== null && routesEqual(currentRoute, next) ? currentRoute : next;
  }
  return currentRoute;
}

function onHashChange(): void {
  const hash = window.location.hash;
  if (hash === currentHash) return;
  currentHash = hash;
  const next = parseHash();
  if (currentRoute !== null && routesEqual(currentRoute, next)) return;
  currentRoute = next;
  routeListeners.forEach((cb) => cb());
}

function subscribeRoute(cb: () => void): () => void {
  if (routeListeners.size === 0) {
    getRouteSnapshot();
    window.addEventListener('hashchange', onHashChange);
  }
  routeListeners.add(cb);
  return () => {
    routeListeners.delete(cb);
    if (routeListeners.size === 0) {
      window.removeEventListener('hashchange', onHashChange);
    }
  };
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribeRoute, getRouteSnapshot, getRouteSnapshot);
}

/* --- Playback hand-off --------------------------------------------------
   Stream URLs can be long and may contain credentials, so they are never
   put in the URL. The chosen PlayRequest lives in memory and the player
   reads it on mount. Reloading /player directly shows a fallback. */

export interface NextEpisodeRef {
  videoId: string;
  title: string;
  type: string;
  metaId: string;
  season?: number;
  episode?: number;
}

export interface PlayRequest {
  url: string;
  fallbackUrls?: string[];
  title: string;
  /** Progress key: episode id for series, meta id for movies. */
  videoId: string;
  metaId?: string;
  metaType?: string;
  season?: number;
  episode?: number;
  poster?: string;
  year?: number;
  addonManifestUrl?: string;
  next?: NextEpisodeRef;
}

const PENDING_PLAY_KEY = 'nuvio-web.v1.pendingPlay';
let pendingPlay: PlayRequest | null = null;
// Last raw sessionStorage payload that was already parsed (or rejected), so
// repeated getPendingPlay() calls with an unchanged payload skip JSON.parse.
let pendingPlayRaw: string | null = null;
let pendingPlayFromStorage: PlayRequest | null = null;

export function playStream(request: PlayRequest): void {
  pendingPlay = request;
  const raw = JSON.stringify(request);
  pendingPlayRaw = raw;
  pendingPlayFromStorage = request;
  try {
    sessionStorage.setItem(PENDING_PLAY_KEY, raw);
  } catch {
    /* ignore sessionStorage errors */
  }
  navigate('/player');
}

export function getPendingPlay(): PlayRequest | null {
  if (pendingPlay) return pendingPlay;
  try {
    const raw = sessionStorage.getItem(PENDING_PLAY_KEY);
    if (!raw) {
      pendingPlayRaw = null;
      pendingPlayFromStorage = null;
      return null;
    }
    if (raw === pendingPlayRaw) return pendingPlayFromStorage;
    const parsed = JSON.parse(raw) as PlayRequest;
    if (parsed && typeof parsed.url === 'string' && typeof parsed.videoId === 'string') {
      pendingPlay = parsed;
      pendingPlayRaw = raw;
      pendingPlayFromStorage = parsed;
      return parsed;
    }
    pendingPlayRaw = raw;
    pendingPlayFromStorage = null;
  } catch {
    /* ignore corrupt sessionStorage */
  }
  return null;
}
