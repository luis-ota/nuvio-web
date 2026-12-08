import { useSyncExternalStore } from "react";

/**
 * Nuvio web prototype — localStorage-backed library store.
 *
 * Holds three independent collections, each under its own namespaced key:
 *   nuvio-web.v1.myList   -> LibraryItem[]
 *   nuvio-web.v1.history  -> HistoryItem[]   (newest first)
 *   nuvio-web.v1.progress -> Record<string, ProgressEntry>
 *
 * All access goes through in-memory state + subscribe/notify, so React
 * components re-render via useSyncExternalStore (see useLibrary) and
 * plain subscribers are notified on every mutation. Storage is never
 * assumed to exist (SSR/tests) and every read/write is wrapped in
 * try/catch: a corrupt payload degrades to an empty collection, and a
 * quota failure trims history once, then keeps the in-memory state.
 */

export const LIBRARY_STORAGE_PREFIX = "nuvio-web.v1." as const;

export const STORAGE_KEYS = {
  myList: `${LIBRARY_STORAGE_PREFIX}myList`,
  history: `${LIBRARY_STORAGE_PREFIX}history`,
  progress: `${LIBRARY_STORAGE_PREFIX}progress`,
} as const;

export interface LibraryItem {
  /** Stremio-style id, e.g. "tt15398776". Assumed unique per title. */
  id: string;
  /** e.g. "movie" | "series" | "anime" | "tv" — kept as a free string. */
  type?: string;
  title: string;
  poster?: string;
  background?: string;
  year?: number;
  overview?: string;
  /** Epoch ms when added (matches official Nuvio Sync `added_at`). */
  addedAt?: number;
}

export interface HistoryItem extends LibraryItem {
  watchedAt: number;
}

export interface ProgressEntry {
  id: string;
  /** Seconds played. */
  position: number;
  /** Total seconds; 0 = unknown length. */
  duration: number;
  /** Epoch ms of the last setProgress call. */
  updatedAt: number;
  /** Display metadata copied in by setProgress, used by Continue Watching. */
  title?: string;
  poster?: string;
  type?: string;
  year?: number;
  /** Content id (series id for episodes) — used by official Nuvio Sync. */
  metaId?: string;
  season?: number;
  episode?: number;
}

export type ProgressMeta = Pick<
  ProgressEntry,
  "title" | "poster" | "type" | "year" | "metaId" | "season" | "episode"
>;

export interface LibraryState {
  myList: LibraryItem[];
  history: HistoryItem[];
  progress: Record<string, ProgressEntry>;
}

export interface LibraryExport {
  version: 1;
  exportedAt: string;
  myList: LibraryItem[];
  history: HistoryItem[];
  progress: Record<string, ProgressEntry>;
}

type Listener = () => void;

const EMPTY_STATE: LibraryState = { myList: [], history: [], progress: {} };

let state: LibraryState = loadInitial();
const listeners = new Set<Listener>();

// ---------------------------------------------------------------------------
// Storage helpers (all guarded: missing storage / quota / corrupt JSON)
// ---------------------------------------------------------------------------

function getStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null; // e.g. storage blocked by the browser
  }
}

function loadKey<T>(key: string, fallback: T): T {
  const storage = getStorage();
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw) as T;
  } catch (err) {
    console.warn(`[nuvio library] Ignoring corrupt value at ${key}:`, err);
    return fallback;
  }
}

function persist(candidate: LibraryState): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    storage.setItem(STORAGE_KEYS.myList, JSON.stringify(candidate.myList));
    storage.setItem(STORAGE_KEYS.history, JSON.stringify(candidate.history));
    storage.setItem(STORAGE_KEYS.progress, JSON.stringify(candidate.progress));
    return true;
  } catch (err) {
    // QuotaExceededError (or storage unavailable mid-session). Caller keeps
    // the in-memory copy, so the session still works; we retry once with a
    // trimmed history in commit().
    console.warn("[nuvio library] Failed to persist library:", err);
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeItem(raw: unknown): LibraryItem | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || raw.id === "") return null;
  return {
    id: raw.id,
    type: typeof raw.type === "string" ? raw.type : undefined,
    title: typeof raw.title === "string" && raw.title !== "" ? raw.title : raw.id,
    poster: typeof raw.poster === "string" ? raw.poster : undefined,
    background: typeof raw.background === "string" ? raw.background : undefined,
    year: typeof raw.year === "number" ? raw.year : undefined,
    overview: typeof raw.overview === "string" ? raw.overview : undefined,
    addedAt: typeof raw.addedAt === "number" ? raw.addedAt : undefined,
  };
}

function sanitizeHistoryItem(raw: unknown): HistoryItem | null {
  const item = sanitizeItem(raw);
  if (!item) return null;
  const watchedAt = isRecord(raw) && typeof raw.watchedAt === "number" ? raw.watchedAt : 0;
  return { ...item, watchedAt };
}

function sanitizeProgressEntry(id: string, raw: unknown): ProgressEntry | null {
  if (!isRecord(raw)) return null;
  const position = typeof raw.position === "number" && raw.position >= 0 ? raw.position : 0;
  const duration = typeof raw.duration === "number" && raw.duration >= 0 ? raw.duration : 0;
  return {
    id,
    position,
    duration,
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : 0,
    title: typeof raw.title === "string" ? raw.title : undefined,
    poster: typeof raw.poster === "string" ? raw.poster : undefined,
    type: typeof raw.type === "string" ? raw.type : undefined,
    year: typeof raw.year === "number" ? raw.year : undefined,
    metaId: typeof raw.metaId === "string" ? raw.metaId : undefined,
    season: typeof raw.season === "number" ? raw.season : undefined,
    episode: typeof raw.episode === "number" ? raw.episode : undefined,
  };
}

function sanitizeState(raw: unknown): LibraryState {
  if (!isRecord(raw)) return { myList: [], history: [], progress: {} };

  const myList = (Array.isArray(raw.myList) ? raw.myList : [])
    .map(sanitizeItem)
    .filter((item): item is LibraryItem => item !== null);

  const history = (Array.isArray(raw.history) ? raw.history : [])
    .map(sanitizeHistoryItem)
    .filter((item): item is HistoryItem => item !== null);

  const progress: Record<string, ProgressEntry> = {};
  if (isRecord(raw.progress)) {
    for (const [id, entry] of Object.entries(raw.progress)) {
      const clean = sanitizeProgressEntry(id, entry);
      if (clean) progress[id] = clean;
    }
  }
  return { myList, history, progress };
}

function loadInitial(): LibraryState {
  return sanitizeState({
    myList: loadKey<unknown>(STORAGE_KEYS.myList, []),
    history: loadKey<unknown>(STORAGE_KEYS.history, []),
    progress: loadKey<unknown>(STORAGE_KEYS.progress, {}),
  });
}

// ---------------------------------------------------------------------------
// Core: state commit + subscribe/notify
// ---------------------------------------------------------------------------

function notify(): void {
  listeners.forEach((listener) => listener());
}

function commit(next: LibraryState): void {
  let toStore = next;
  if (!persist(toStore) && toStore.history.length > 0) {
    // Quota fallback: history is newest-first, so keep only the newest half
    // (and retry once). In-memory state matches what was actually saved.
    toStore = { ...toStore, history: toStore.history.slice(0, Math.ceil(toStore.history.length / 2)) };
    persist(toStore);
  }
  state = toStore;
  notify();
}

export function getState(): LibraryState {
  return state;
}

/** Subscribe to any library change. Returns an unsubscribe function. */
export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** React hook backed by useSyncExternalStore; re-renders on any mutation. */
export function useLibrary(): LibraryState {
  return useSyncExternalStore(subscribe, getState, getState);
}

// Keep other tabs in sync: a write in one tab reloads the others.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key.startsWith(LIBRARY_STORAGE_PREFIX)) {
      state = loadInitial();
      notify();
    }
  });
}

// ---------------------------------------------------------------------------
// My List
// ---------------------------------------------------------------------------

export function isInMyList(id: string): boolean {
  return state.myList.some((item) => item.id === id);
}

/** Adds the item (newest first) or removes it if already listed. Returns true if now listed. */
export function toggleList(item: LibraryItem): boolean {
  if (isInMyList(item.id)) {
    removeFromList(item.id);
    return false;
  }
  commit({ ...state, myList: [{ ...item, addedAt: item.addedAt ?? Date.now() }, ...state.myList] });
  return true;
}

export function removeFromList(id: string): void {
  if (!isInMyList(id)) return;
  commit({ ...state, myList: state.myList.filter((item) => item.id !== id) });
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

/** Moves the item to the front of history (deduped by id) with watchedAt = now. */
export function recordHistory(item: LibraryItem): void {
  const entry: HistoryItem = { ...item, watchedAt: Date.now() };
  commit({
    ...state,
    history: [entry, ...state.history.filter((h) => h.id !== item.id)],
  });
}

export function removeFromHistory(id: string): void {
  if (!state.history.some((item) => item.id === id)) return;
  commit({ ...state, history: state.history.filter((item) => item.id !== id) });
}

export function clearHistory(): void {
  if (state.history.length === 0) return;
  commit({ ...state, history: [] });
}

// ---------------------------------------------------------------------------
// Progress / Continue Watching
// ---------------------------------------------------------------------------

export function getProgress(id: string): ProgressEntry | undefined {
  return state.progress[id];
}

/**
 * Records playback position for an id. Pass `meta` (title/poster/...) once
 * so Continue Watching can render a card without a separate catalog lookup;
 * existing metadata is preserved when meta is omitted on later calls.
 */
export function setProgress(
  id: string,
  position: number,
  duration: number,
  meta?: ProgressMeta,
): ProgressEntry {
  const previous = state.progress[id];
  const entry: ProgressEntry = {
    id,
    position: Math.max(0, position),
    duration: Math.max(0, duration),
    updatedAt: Date.now(),
    title: meta?.title ?? previous?.title,
    poster: meta?.poster ?? previous?.poster,
    type: meta?.type ?? previous?.type,
    year: meta?.year ?? previous?.year,
    metaId: meta?.metaId ?? previous?.metaId,
    season: meta?.season ?? previous?.season,
    episode: meta?.episode ?? previous?.episode,
  };
  commit({ ...state, progress: { ...state.progress, [id]: entry } });
  return entry;
}

export function removeProgress(id: string): void {
  if (!(id in state.progress)) return;
  const progress = { ...state.progress };
  delete progress[id];
  commit({ ...state, progress });
}

/**
 * In-progress items only: started (position > 0), has a known duration,
 * and not finished (< 95% watched). Sorted most-recently-watched first.
 */
export function getContinueWatching(from: LibraryState = state): ProgressEntry[] {
  return Object.values(from.progress)
    .filter(
      (entry) =>
        entry.position > 0 &&
        entry.duration > 0 &&
        entry.position / entry.duration < 0.95,
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Replaces My List wholesale (used by official-app sync merges). */
export function replaceMyList(items: LibraryItem[]): void {
  const clean = items
    .map(sanitizeItem)
    .filter((item): item is LibraryItem => item !== null);
  commit({ ...state, myList: clean });
}

/** Replaces history wholesale (used by official-app sync merges). */
export function replaceHistory(items: HistoryItem[]): void {
  const clean = items
    .map(sanitizeHistoryItem)
    .filter((item): item is HistoryItem => item !== null)
    .sort((a, b) => b.watchedAt - a.watchedAt);
  commit({ ...state, history: clean });
}

/** Merges remote progress entries, keeping the newest per id by updatedAt. */
export function applyProgressEntries(entries: ProgressEntry[]): void {
  if (entries.length === 0) return;
  const next = { ...state.progress };
  for (const entry of entries) {
    const current = next[entry.id];
    if (!current || entry.updatedAt >= current.updatedAt) {
      next[entry.id] = {
        ...entry,
        title: entry.title ?? current?.title,
        poster: entry.poster ?? current?.poster,
        type: entry.type ?? current?.type,
        year: entry.year ?? current?.year,
        metaId: entry.metaId ?? current?.metaId,
        season: entry.season ?? current?.season,
        episode: entry.episode ?? current?.episode,
      };
    }
  }
  commit({ ...state, progress: next });
}

// ---------------------------------------------------------------------------
// Reset + export/import
// ---------------------------------------------------------------------------

export function clearAll(): void {
  const storage = getStorage();
  if (storage) {
    for (const key of Object.values(STORAGE_KEYS)) {
      try {
        storage.removeItem(key);
      } catch (err) {
        console.warn(`[nuvio library] Failed to remove ${key}:`, err);
      }
    }
  }
  state = { ...EMPTY_STATE };
  notify();
}

export function exportJSON(): string {
  const payload: LibraryExport = {
    version: 1,
    exportedAt: new Date().toISOString(),
    myList: state.myList,
    history: state.history,
    progress: state.progress,
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Replaces the whole library from an exportJSON() payload (a bare
 * { myList, history, progress } object is also accepted). Invalid entries
 * are dropped by the sanitizers. Returns false on unparseable input and
 * leaves the current library untouched in that case.
 */
export function importJSON(json: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    console.warn("[nuvio library] importJSON: invalid JSON:", err);
    return false;
  }
  if (!isRecord(parsed)) return false;
  commit(sanitizeState(parsed));
  return true;
}
