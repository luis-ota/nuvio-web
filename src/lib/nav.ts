import { useEffect, useState } from 'react';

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

export function parseHash(): Route {
  const raw = window.location.hash.replace(/^#/, '') || '/';
  const [pathPart, queryPart] = raw.split('?');
  const params = new URLSearchParams(queryPart ?? '');
  const segments = pathPart.split('/').filter(Boolean).map(decodeURIComponent);
  const [head] = segments;

  if (segments.length === 0) return { name: 'home' };
  if (head === 'discover') return { name: 'discover', catKey: params.get('cat') ?? undefined };
  if (head === 'search') return { name: 'search', query: params.get('q') ?? undefined };
  if (head === 'library') return { name: 'library', tab: params.get('tab') ?? undefined };
  if (head === 'settings') return { name: 'settings' };
  if (head === 'player') return { name: 'player' };
  if (head === 'meta' && segments.length >= 3) {
    return { name: 'meta', type: segments[1], id: segments.slice(2).join('/') };
  }
  return { name: 'home' };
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

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash());
  useEffect(() => {
    const onChange = () => setRoute(parseHash());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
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

export function playStream(request: PlayRequest): void {
  pendingPlay = request;
  try {
    sessionStorage.setItem(PENDING_PLAY_KEY, JSON.stringify(request));
  } catch {
    /* ignore sessionStorage errors */
  }
  navigate('/player');
}

export function getPendingPlay(): PlayRequest | null {
  if (pendingPlay) return pendingPlay;
  try {
    const raw = sessionStorage.getItem(PENDING_PLAY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PlayRequest;
    if (parsed && typeof parsed.url === 'string' && typeof parsed.videoId === 'string') {
      pendingPlay = parsed;
      return parsed;
    }
  } catch {
    /* ignore corrupt sessionStorage */
  }
  return null;
}
