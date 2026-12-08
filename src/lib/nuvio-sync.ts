import { useSyncExternalStore } from 'react';
import { fetchManifest, fetchMeta } from './addon-client';
import {
  getAddons,
  replaceAddons,
  subscribeAddons,
} from './addon-store';
import { isDemoId } from './demo';
import {
  applyProgressEntries,
  getState,
  removeFromList,
  removeProgress,
  replaceHistory,
  replaceMyList,
  subscribe as subscribeLibrary,
  type HistoryItem,
  type LibraryItem,
  type LibraryState,
  type ProgressEntry,
} from './library-store';
import { metaIdFromVideoId } from './streams';
import type { InstalledAddon, Manifest } from './types';

/* Official Nuvio Sync client.
   Talks to the same Supabase backend as the official Nuvio apps
   (https://api.nuvio.tv by default, overridable for self-hosted
   servers) using the same public RPCs the apps use:
   sync_push_addons, sync_pull_library / _delta, sync_push_watch_progress,
   sync_pull_watched_items, sync_pull_profiles, …
   Sign in with the same Nuvio account and addons / My List / progress /
   history stay in sync between this web app and the official app.
   Demo-catalog items are never synced. */

export const DEFAULT_SUPABASE_URL = 'https://api.nuvio.tv';
// Publishable anon key from the official public web config (nuvio.tv/config.js).
// It is safe to ship in browsers: all data access is protected by the
// account session + row-level security, exactly like the official web app.
export const DEFAULT_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzgxNTIxMzQ2LCJleHAiOjE5MzkyMDEzNDZ9.tmQaj682pwzehpqlgCDMnySOqiUvpgRbrE43T4VJpDI';

const CONFIG_KEY = 'nuvio-web.v1.nuvioConfig';
const SESSION_KEY = 'nuvio-web.v1.nuvioSession';
const CURSORS_KEY = 'nuvio-web.v1.syncCursors';
const PROFILE_KEY = 'nuvio-web.v1.syncProfileId';
const CLIENT_ID_KEY = 'nuvio-web.v1.syncClientId';

export interface SyncConfig {
  url: string;
  anonKey: string;
}

export interface NuvioSession {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  user_id: string;
  email: string;
}

export interface RemoteProfile {
  profile_index: number;
  name: string;
  [key: string]: unknown;
}

export interface NuvioSyncState {
  session: NuvioSession | null;
  config: SyncConfig;
  profiles: RemoteProfile[];
  profileId: number;
  busy: boolean;
  lastSyncAt: number | null;
  error: string | null;
}

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

function loadConfig(): SyncConfig {
  const saved = readJson<Partial<SyncConfig>>(CONFIG_KEY);
  return {
    url: (saved?.url ?? DEFAULT_SUPABASE_URL).replace(/\/$/, ''),
    anonKey: saved?.anonKey ?? DEFAULT_ANON_KEY,
  };
}

function loadProfileId(): number {
  try {
    const n = Number(localStorage.getItem(PROFILE_KEY));
    return Number.isInteger(n) && n > 0 ? n : 1;
  } catch {
    return 1;
  }
}

let syncState: NuvioSyncState = {
  session: readJson<NuvioSession>(SESSION_KEY),
  config: loadConfig(),
  profiles: [],
  profileId: loadProfileId(),
  busy: false,
  lastSyncAt: null,
  error: null,
};

const listeners = new Set<() => void>();
function notify(): void {
  listeners.forEach((fn) => fn());
}
function setState(patch: Partial<NuvioSyncState>): void {
  syncState = { ...syncState, ...patch };
  notify();
}
function subscribeState(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function useNuvioSyncState(): NuvioSyncState {
  return useSyncExternalStore(subscribeState, () => syncState, () => syncState);
}

export function getSyncState(): NuvioSyncState {
  return syncState;
}

export function setSyncConfig(url: string, anonKey: string): void {
  const config = {
    url: (url.trim() || DEFAULT_SUPABASE_URL).replace(/\/$/, ''),
    anonKey: anonKey.trim() || DEFAULT_ANON_KEY,
  };
  writeJson(CONFIG_KEY, config);
  setState({ config });
}

function clientId(): string {
  let id: string | null = null;
  try {
    id = localStorage.getItem(CLIENT_ID_KEY);
  } catch {
    /* ignore */
  }
  if (id && id.length >= 16 && id.length <= 96) return id;
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  id = `nuvio-web-${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')}`;
  try {
    localStorage.setItem(CLIENT_ID_KEY, id);
  } catch {
    /* ignore */
  }
  return id;
}

interface Cursors {
  uid: string;
  pid: number;
  library: number;
  progress: number;
  watched: number;
}

function loadCursors(): Cursors {
  const session = syncState.session;
  const saved = readJson<Cursors>(CURSORS_KEY);
  if (saved && session && saved.uid === session.user_id && saved.pid === syncState.profileId) {
    return saved;
  }
  return { uid: session?.user_id ?? '', pid: syncState.profileId, library: 0, progress: 0, watched: 0 };
}

function saveCursors(cursors: Cursors): void {
  writeJson(CURSORS_KEY, cursors);
}

// ---------------------------------------------------------------------------
// HTTP helpers (Supabase Auth + PostgREST RPC)
// ---------------------------------------------------------------------------

async function refreshSession(): Promise<boolean> {
  const session = syncState.session;
  if (!session?.refresh_token) return false;
  try {
    const res = await fetch(`${syncState.config.url}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: syncState.config.anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: session.refresh_token }),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
    };
    const next: NuvioSession = {
      ...session,
      access_token: data.access_token,
      refresh_token: data.refresh_token ?? session.refresh_token,
      expires_at: Date.now() + (data.expires_in ?? 3600) * 1000,
    };
    writeJson(SESSION_KEY, next);
    setState({ session: next });
    return true;
  } catch {
    return false;
  }
}

async function request(path: string, init: RequestInit, retry = true): Promise<Response> {
  const session = syncState.session;
  const headers = new Headers(init.headers);
  headers.set('apikey', syncState.config.anonKey);
  if (session) headers.set('Authorization', `Bearer ${session.access_token}`);
  const res = await fetch(`${syncState.config.url}${path}`, { ...init, headers });
  if (res.status === 401 && retry && session) {
    if (await refreshSession()) return request(path, init, false);
  }
  return res;
}

async function rpc<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const res = await request(`/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? (JSON.parse(text) as unknown) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message =
      data && typeof data === 'object' && 'message' in data
        ? String((data as { message: unknown }).message)
        : `Sync request failed (${res.status}).`;
    throw new Error(message);
  }
  return data as T;
}

async function restGet<T>(query: string): Promise<T> {
  const res = await request(`/rest/v1/${query}`, { method: 'GET' });
  if (!res.ok) throw new Error(`Sync request failed (${res.status}).`);
  return (await res.json()) as T;
}

function originParam(): Record<string, string> {
  return { p_origin_client_id: clientId() };
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

function saveSession(data: {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  user?: { id?: string; email?: string };
}): NuvioSession {
  const session: NuvioSession = {
    access_token: data.access_token,
    refresh_token: data.refresh_token ?? '',
    expires_at: Date.now() + (data.expires_in ?? 3600) * 1000,
    user_id: data.user?.id ?? '',
    email: data.user?.email ?? '',
  };
  writeJson(SESSION_KEY, session);
  writeJson(CURSORS_KEY, null);
  setState({ session, profiles: [], error: null });
  return session;
}

export async function signIn(email: string, password: string): Promise<void> {
  const res = await fetch(`${syncState.config.url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: syncState.config.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), password }),
  });
  const data = (await res.json().catch(() => null)) as
    | (Parameters<typeof saveSession>[0] & { message?: string; error_description?: string })
    | null;
  if (!res.ok || !data?.access_token) {
    throw new Error(data?.error_description ?? data?.message ?? 'Sign-in failed. Check your email and password.');
  }
  saveSession(data);
  await initialSync();
  startSyncEngine();
}

export async function signUp(email: string, password: string): Promise<void> {
  const res = await fetch(`${syncState.config.url}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: syncState.config.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), password }),
  });
  const data = (await res.json().catch(() => null)) as
    | (Parameters<typeof saveSession>[0] & { message?: string; error_description?: string })
    | null;
  if (!res.ok) {
    throw new Error(data?.error_description ?? data?.message ?? 'Sign-up failed. Try again.');
  }
  if (data?.access_token) {
    saveSession(data);
    await initialSync();
    startSyncEngine();
    return;
  }
  throw new Error('Account created. Confirm the email we sent you, then sign in here.');
}

export async function signOut(): Promise<void> {
  try {
    await request('/auth/v1/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
  } catch {
    /* local sign-out proceeds regardless */
  }
  if (pushTimer) {
    window.clearTimeout(pushTimer);
    pushTimer = null;
  }
  if (addonTimer) {
    window.clearTimeout(addonTimer);
    addonTimer = null;
  }
  stopSyncListeners?.();
  stopSyncListeners = null;
  engineStarted = false;
  writeJson(SESSION_KEY, null);
  writeJson(CURSORS_KEY, null);
  baseline = null;
  setState({ session: null, profiles: [], lastSyncAt: null, error: null });
}

export function setActiveProfile(profileId: number): void {
  try {
    localStorage.setItem(PROFILE_KEY, String(profileId));
  } catch {
    /* ignore */
  }
  writeJson(CURSORS_KEY, null);
  baseline = null;
  setState({ profileId, profiles: syncState.profiles });
  void initialSync()
    .then(() => startSyncEngine())
    .catch((err: unknown) =>
      setState({ error: err instanceof Error ? err.message : 'Profile switch sync failed.' }),
    );
}

// ---------------------------------------------------------------------------
// Remote shapes (mirroring the official app's sync DTOs)
// ---------------------------------------------------------------------------

interface RemoteAddon {
  url: string;
  name?: string | null;
  enabled?: boolean;
  sort_order?: number;
}

interface RemoteLibraryItem {
  content_id: string;
  content_type: string;
  name?: string;
  poster?: string | null;
  background?: string | null;
  description?: string | null;
  release_info?: string | null;
  genres?: string[];
  added_at?: number;
}

interface RemoteProgressEvent {
  event_id: number;
  operation: string;
  progress_key?: string;
  content_id: string;
  content_type: string;
  video_id?: string;
  season?: number | null;
  episode?: number | null;
  position?: number;
  duration?: number;
  last_watched?: number;
}

interface RemoteWatchedEvent {
  event_id: number;
  operation: string;
  content_id: string;
  content_type: string;
  title?: string;
  season?: number | null;
  episode?: number | null;
  watched_at?: number;
}

interface RemoteLibraryEvent extends RemoteLibraryItem {
  event_id: number;
  operation: string;
}

function parseSeasonEpisode(
  entry: ProgressEntry,
): { contentId: string; season?: number; episode?: number } {
  let contentId = entry.metaId ?? entry.id;
  let season = entry.season;
  let episode = entry.episode;
  if (season === undefined || episode === undefined) {
    const parts = entry.id.split(':');
    if (parts.length >= 3) {
      const lastTwo = parts.slice(-2);
      if (lastTwo.every((p) => /^\d+$/.test(p))) {
        season = season ?? Number(lastTwo[0]);
        episode = episode ?? Number(lastTwo[1]);
        if (!entry.metaId) contentId = parts.slice(0, -2).join(':');
      }
    }
  }
  return { contentId, season, episode };
}

function progressKeyOf(entry: ProgressEntry): string {
  const { contentId, season, episode } = parseSeasonEpisode(entry);
  return season !== undefined && episode !== undefined
    ? `${contentId}_s${season}e${episode}`
    : contentId;
}

function libraryItemFromRemote(remote: RemoteLibraryItem): LibraryItem {
  const yearRaw = remote.release_info ? Number.parseInt(remote.release_info, 10) : NaN;
  return {
    id: remote.content_id,
    type: remote.content_type,
    title: remote.name ?? remote.content_id,
    poster: remote.poster ?? undefined,
    background: remote.background ?? undefined,
    year: Number.isFinite(yearRaw) && yearRaw > 1900 && yearRaw < 2100 ? yearRaw : undefined,
    overview: remote.description ?? undefined,
    addedAt: remote.added_at ?? undefined,
  };
}

function normalizeStoredAddonUrl(url: string): string {
  const trimmed = url.trim().replace(/\/$/, '');
  return trimmed.endsWith('/manifest.json') ? trimmed : `${trimmed}/manifest.json`;
}

// ---------------------------------------------------------------------------
// Pull: addons / library snapshot+delta / progress delta / watched delta
// ---------------------------------------------------------------------------

async function pullRemoteAddons(): Promise<RemoteAddon[]> {
  const session = syncState.session;
  if (!session) return [];
  const rows = await restGet<RemoteAddon[]>(
    `addons?select=url,name,enabled,sort_order&user_id=eq.${encodeURIComponent(session.user_id)}&profile_id=eq.${syncState.profileId}&order=sort_order.asc`,
  );
  return Array.isArray(rows) ? rows : [];
}

async function pullLibrarySnapshot(): Promise<RemoteLibraryItem[]> {
  const all: RemoteLibraryItem[] = [];
  const pageSize = 100;
  for (let offset = 0; offset < 5000; offset += pageSize) {
    const page = await rpc<RemoteLibraryItem[]>('sync_pull_library', {
      p_profile_id: syncState.profileId,
      p_limit: pageSize,
      p_offset: offset,
    });
    const rows = Array.isArray(page) ? page : [];
    all.push(...rows);
    if (rows.length < pageSize) break;
  }
  return all;
}

async function pullLibraryDelta(): Promise<void> {
  const cursors = loadCursors();
  for (;;) {
    const events = await rpc<RemoteLibraryEvent[]>('sync_pull_library_delta', {
      p_profile_id: syncState.profileId,
      p_since_event_id: cursors.library,
      p_limit: 500,
    });
    const rows = Array.isArray(events) ? events : [];
    if (rows.length === 0) break;
    for (const event of [...rows].sort((a, b) => a.event_id - b.event_id)) {
      cursors.library = Math.max(cursors.library, event.event_id);
      if (isDemoId(event.content_id)) continue;
      if (event.operation.toLowerCase().includes('delet')) {
        removeFromList(event.content_id);
      } else {
        const remote = libraryItemFromRemote(event);
        const current = getState().myList;
        const existing = current.find((i) => i.id === remote.id);
        if (!existing || (remote.addedAt ?? 0) >= (existing.addedAt ?? 0)) {
          replaceMyList(
            existing
              ? current.map((i) => (i.id === remote.id ? remote : i))
              : [remote, ...current],
          );
        }
      }
    }
    if (rows.length < 500) break;
  }
  saveCursors(cursors);
}

async function pullProgressDelta(): Promise<void> {
  const cursors = loadCursors();
  const upserts: ProgressEntry[] = [];
  for (;;) {
    const events = await rpc<RemoteProgressEvent[]>('sync_pull_watch_progress_delta', {
      p_profile_id: syncState.profileId,
      p_since_event_id: cursors.progress,
      p_limit: 500,
    });
    const rows = Array.isArray(events) ? events : [];
    if (rows.length === 0) break;
    for (const event of [...rows].sort((a, b) => a.event_id - b.event_id)) {
      cursors.progress = Math.max(cursors.progress, event.event_id);
      const videoId = event.video_id || event.content_id;
      if (!videoId || isDemoId(event.content_id)) continue;
      if (event.operation.toLowerCase().includes('delet')) {
        removeProgress(videoId);
      } else {
        upserts.push({
          id: videoId,
          position: (event.position ?? 0) / 1000,
          duration: (event.duration ?? 0) / 1000,
          updatedAt: event.last_watched ?? Date.now(),
          type: event.content_type,
          metaId: event.content_id,
          season: event.season ?? undefined,
          episode: event.episode ?? undefined,
        });
      }
    }
    if (rows.length < 500) break;
  }
  if (upserts.length > 0) applyProgressEntries(upserts);
  saveCursors(cursors);
}

async function pullWatchedDelta(): Promise<void> {
  const cursors = loadCursors();
  for (;;) {
    const events = await rpc<RemoteWatchedEvent[]>('sync_pull_watched_items_delta', {
      p_profile_id: syncState.profileId,
      p_since_event_id: cursors.watched,
      p_limit: 500,
    });
    const rows = Array.isArray(events) ? events : [];
    if (rows.length === 0) break;
    const byId = new Map(getState().history.map((h) => [h.id, h] as const));
    for (const event of [...rows].sort((a, b) => a.event_id - b.event_id)) {
      cursors.watched = Math.max(cursors.watched, event.event_id);
      if (isDemoId(event.content_id)) continue;
      if (event.operation.toLowerCase().includes('delet')) {
        byId.delete(event.content_id);
      } else {
        const existing = byId.get(event.content_id);
        const watchedAt = event.watched_at ?? Date.now();
        if (!existing || watchedAt >= existing.watchedAt) {
          const item: HistoryItem = {
            id: event.content_id,
            type: event.content_type,
            title: event.title || existing?.title || event.content_id,
            poster: existing?.poster,
            year: existing?.year,
            watchedAt,
          };
          byId.set(item.id, item);
        }
      }
    }
    replaceHistory([...byId.values()]);
    if (rows.length < 500) break;
  }
  saveCursors(cursors);
}

async function enrichProgressTitles(): Promise<void> {
  const missing = Object.values(getState().progress)
    .filter((e) => !e.title || !e.poster)
    .slice(0, 20);
  const addons = getAddons().filter((a) => a.enabled);
  for (const entry of missing) {
    const metaId = entry.metaId ?? metaIdFromVideoId(entry.id);
    if (isDemoId(metaId)) continue;
    for (const addon of addons) {
      try {
        const meta = await fetchMeta(addon.manifestUrl, entry.type ?? 'movie', metaId);
        applyProgressEntries([
          { ...entry, title: meta.name, poster: meta.poster ?? entry.poster },
        ]);
        break;
      } catch {
        /* try the next addon */
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Push: addons (full list) + library/progress/history (diff vs baseline)
// ---------------------------------------------------------------------------

async function pushAddons(): Promise<void> {
  if (!syncState.session) return;
  const addons = getAddons();
  await rpc('sync_push_addons', {
    p_addons: addons.map((addon, index) => ({
      url: addon.manifestUrl,
      sort_order: index,
      enabled: addon.enabled,
      ...(addon.manifest.id ? { name: addon.manifest.name } : {}),
    })),
    p_profile_id: syncState.profileId,
    ...originParam(),
  });
}

let baseline: LibraryState | null = null;
let applyingRemote = false;

function cloneState(state: LibraryState): LibraryState {
  return JSON.parse(JSON.stringify(state)) as LibraryState;
}

async function pushLibraryDiff(current: LibraryState): Promise<void> {
  if (!baseline) return;
  const pid = syncState.profileId;
  const origin = originParam();

  const deletes = baseline.myList.filter(
    (item) => !current.myList.some((i) => i.id === item.id) && !isDemoId(item.id),
  );
  if (deletes.length > 0) {
    await rpc('sync_delete_library_items', {
      p_keys: deletes.map((i) => ({ content_id: i.id, content_type: i.type ?? 'movie' })),
      p_profile_id: pid,
      ...origin,
    });
  }

  const upserts = current.myList.filter((item) => {
    if (isDemoId(item.id)) return false;
    const prev = baseline?.myList.find((i) => i.id === item.id);
    return !prev || prev.addedAt !== item.addedAt || prev.title !== item.title;
  });
  if (upserts.length > 0) {
    await rpc('sync_push_library_items', {
      p_items: upserts.map((item) => ({
        content_id: item.id,
        content_type: item.type ?? 'movie',
        name: item.title,
        poster: item.poster ?? null,
        poster_shape: 'POSTER',
        background: item.background ?? null,
        description: item.overview ?? null,
        release_info: item.year ? String(item.year) : null,
        imdb_rating: null,
        genres: [],
        addon_base_url: null,
        added_at: item.addedAt ?? Date.now(),
      })),
      p_profile_id: pid,
      ...origin,
    });
  }
}

async function pushProgressDiff(current: LibraryState): Promise<void> {
  if (!baseline) return;
  const pid = syncState.profileId;
  const origin = originParam();

  const deleteKeys = Object.values(baseline.progress)
    .filter((entry) => !(entry.id in current.progress))
    .map((entry) => progressKeyOf(entry))
    .filter((key) => !isDemoId(key.split('_s')[0]));
  if (deleteKeys.length > 0) {
    await rpc('sync_delete_watch_progress', {
      p_keys: deleteKeys,
      p_profile_id: pid,
      ...origin,
    });
  }

  const entries: Array<Record<string, unknown>> = [];
  for (const entry of Object.values(current.progress)) {
    const { contentId, season, episode } = parseSeasonEpisode(entry);
    if (isDemoId(contentId) || entry.duration <= 0) continue;
    const prev = baseline.progress[entry.id];
    if (
      prev &&
      prev.position === entry.position &&
      prev.duration === entry.duration &&
      prev.updatedAt === entry.updatedAt
    ) {
      continue;
    }
    entries.push({
      content_id: contentId,
      content_type: entry.type ?? (season !== undefined ? 'series' : 'movie'),
      video_id: entry.id,
      ...(season !== undefined ? { season } : {}),
      ...(episode !== undefined ? { episode } : {}),
      position: Math.round(entry.position * 1000),
      duration: Math.round(entry.duration * 1000),
      last_watched: entry.updatedAt,
      progress_key: progressKeyOf(entry),
    });
  }
  if (entries.length > 0) {
    await rpc('sync_push_watch_progress', {
      p_entries: entries,
      p_profile_id: pid,
      ...origin,
    });
  }
}

async function pushWatchedDiff(current: LibraryState): Promise<void> {
  if (!baseline) return;
  const pid = syncState.profileId;
  const origin = originParam();

  const deletes = baseline.history.filter(
    (item) => !current.history.some((h) => h.id === item.id) && !isDemoId(item.id),
  );
  if (deletes.length > 0) {
    await rpc('sync_delete_watched_items', {
      p_keys: deletes.map((i) => ({ content_id: i.id })),
      p_profile_id: pid,
      ...origin,
    });
  }

  const upserts = current.history.filter((item) => {
    if (isDemoId(item.id)) return false;
    const prev = baseline?.history.find((h) => h.id === item.id);
    return !prev || prev.watchedAt !== item.watchedAt;
  });
  if (upserts.length > 0) {
    await rpc('sync_push_watched_items', {
      p_items: upserts.map((item) => ({
        content_id: item.id,
        content_type: item.type ?? 'movie',
        title: item.title,
        season: null,
        episode: null,
        watched_at: item.watchedAt,
      })),
      p_profile_id: pid,
      ...origin,
    });
  }
}

async function pushDiffNow(): Promise<void> {
  if (!syncState.session || applyingRemote || !baseline) return;
  const current = getState();
  try {
    await pushProgressDiff(current);
    await pushLibraryDiff(current);
    await pushWatchedDiff(current);
    baseline = cloneState(current);
    setState({ lastSyncAt: Date.now(), error: null });
    saveCursors(loadCursors());
  } catch (err) {
    setState({
      error: err instanceof Error ? `Couldn't push changes: ${err.message}` : "Couldn't push changes.",
    });
  }
}

// ---------------------------------------------------------------------------
// Initial sync + engine
// ---------------------------------------------------------------------------

async function ensureProfile(): Promise<RemoteProfile[]> {
  let profiles: RemoteProfile[] = [];
  try {
    const rows = await rpc<RemoteProfile[]>('sync_pull_profiles', {});
    profiles = Array.isArray(rows) ? rows : [];
  } catch {
    profiles = [];
  }
  if (profiles.length === 0) {
    await rpc('sync_push_profiles', {
      p_client_max_profiles: 6,
      p_profiles: [
        {
          profile_index: 1,
          name: 'Default',
          avatar_color_hex: '#E8FF47',
          uses_primary_addons: false,
          uses_primary_plugins: false,
          avatar_id: null,
          avatar_url: null,
          profile_background_id: null,
          profile_background_url: null,
        },
      ],
      ...originParam(),
    });
    profiles = [{ profile_index: 1, name: 'Default' }];
  }
  return profiles;
}

let initialSyncRunning = false;

async function initialSync(): Promise<void> {
  if (!syncState.session || initialSyncRunning) return;
  initialSyncRunning = true;
  setState({ busy: true, error: null });
  try {
    const profiles = await ensureProfile();
    const wanted = syncState.profileId;
    const pid = profiles.some((p) => p.profile_index === wanted)
      ? wanted
      : profiles[0].profile_index;
    if (pid !== wanted) {
      try {
        localStorage.setItem(PROFILE_KEY, String(pid));
      } catch {
        /* ignore */
      }
    }
    setState({ profiles, profileId: pid });

    applyingRemote = true;
    try {
      // Addons: remote wins when non-empty (same rule as official apps),
      // otherwise push the local list up.
      const remoteAddons = await pullRemoteAddons();
      if (remoteAddons.length > 0) {
        const installed: InstalledAddon[] = [];
        for (const remote of remoteAddons) {
          const manifestUrl = normalizeStoredAddonUrl(remote.url);
          let manifest: Manifest;
          try {
            manifest = await fetchManifest(manifestUrl);
          } catch {
            let host = manifestUrl;
            try {
              host = new URL(manifestUrl).host;
            } catch {
              /* keep raw */
            }
            manifest = {
              id: '',
              name: remote.name ?? host,
              types: [],
              catalogs: [],
              resources: [],
            } as Manifest;
          }
          installed.push({
            manifestUrl,
            manifest,
            enabled: remote.enabled ?? true,
            installedAt: Date.now(),
          });
        }
        replaceAddons(installed);
      } else if (getAddons().length > 0) {
        await pushAddons();
      }

      // Library: union merge of the remote snapshot (never deletes local).
      const remoteLibrary = await pullLibrarySnapshot();
      if (remoteLibrary.length > 0) {
        const byId = new Map(getState().myList.map((i) => [i.id, i] as const));
        for (const remote of remoteLibrary) {
          if (isDemoId(remote.content_id)) continue;
          const item = libraryItemFromRemote(remote);
          const existing = byId.get(item.id);
          if (!existing || (item.addedAt ?? 0) >= (existing.addedAt ?? 0)) {
            byId.set(item.id, item);
          }
        }
        replaceMyList(
          [...byId.values()].sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0)),
        );
      }

      const cursors = loadCursors();
      try {
        const cursor = await rpc<number>('sync_get_library_delta_cursor', {
          p_profile_id: syncState.profileId,
        });
        cursors.library = Number(cursor) || 0;
      } catch {
        /* keep existing cursor */
      }
      saveCursors(cursors);

      await pullProgressDelta();
      await pullWatchedDelta();
      await enrichProgressTitles();
    } finally {
      applyingRemote = false;
    }

    baseline = cloneState(getState());
    setState({ lastSyncAt: Date.now(), error: null });
  } catch (err) {
    setState({
      error: err instanceof Error ? err.message : 'Initial sync failed.',
    });
    throw err instanceof Error ? err : new Error('Initial sync failed.');
  } finally {
    initialSyncRunning = false;
    setState({ busy: false });
  }
}

export async function pullDeltasNow(): Promise<void> {
  if (!syncState.session) return;
  setState({ busy: true, error: null });
  applyingRemote = true;
  try {
    await pullLibraryDelta();
    await pullProgressDelta();
    await pullWatchedDelta();
    baseline = cloneState(getState());
    setState({ lastSyncAt: Date.now(), error: null });
  } catch (err) {
    setState({
      error: err instanceof Error ? err.message : 'Sync failed.',
    });
  } finally {
    applyingRemote = false;
    setState({ busy: false });
  }
}

let engineStarted = false;
let pushTimer: number | null = null;
let addonTimer: number | null = null;
let stopSyncListeners: (() => void) | null = null;

function schedulePush(): void {
  if (pushTimer) window.clearTimeout(pushTimer);
  pushTimer = window.setTimeout(() => {
    pushTimer = null;
    void pushDiffNow();
  }, 1500);
}

function scheduleAddonPush(): void {
  if (addonTimer) window.clearTimeout(addonTimer);
  addonTimer = window.setTimeout(() => {
    addonTimer = null;
    if (!syncState.session || applyingRemote) return;
    void pushAddons()
      .then(() => setState({ lastSyncAt: Date.now(), error: null }))
      .catch((err: unknown) =>
        setState({
          error: err instanceof Error ? `Couldn't sync addons: ${err.message}` : "Couldn't sync addons.",
        }),
      );
  }, 1000);
}

export function startSyncEngine(): void {
  if (engineStarted || !syncState.session) return;
  engineStarted = true;
  baseline = cloneState(getState());
  const unsubLib = subscribeLibrary(() => {
    if (!applyingRemote && syncState.session) schedulePush();
  });
  const unsubAddons = subscribeAddons(() => {
    if (!applyingRemote && syncState.session) scheduleAddonPush();
  });
  const onFocus = () => {
    if (document.visibilityState === 'visible') void pullDeltasNow();
  };
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onFocus);
  stopSyncListeners = () => {
    unsubLib();
    unsubAddons();
    window.removeEventListener('focus', onFocus);
    document.removeEventListener('visibilitychange', onFocus);
  };
}

/** Call once on app start: resume sync when a saved session exists. */
export function resumeSyncOnLoad(): void {
  if (!syncState.session) return;
  void initialSync()
    .then(() => {
      startSyncEngine();
    })
    .catch(() => {
      /* error already surfaced in state */
    });
}
