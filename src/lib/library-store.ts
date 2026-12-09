import { useCallback, useSyncExternalStore } from "react";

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
 *
 * Writes are per-slice and coalesced: a mutation only rewrites the
 * localStorage keys it changed. Playback progress (saved every ~5s by
 * the player) is applied in memory immediately but flushed to storage
 * at most once per coalescing window, and synchronously on pagehide /
 * visibility-hidden so no graceful exit loses progress.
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
  /** Epoch ms when position/duration/metadata last changed. */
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

let state: LibraryState = loadInitial();
/**
 * Cached useSyncExternalStore snapshot: the exact same reference until a
 * commit replaces state, so getState() can never return a fresh identity
 * per call (which would loop/re-render on every read).
 */
let snapshot: LibraryState = state;
const listeners = new Set<Listener>();

type Slice = "myList" | "history" | "progress";
const SLICES: Slice[] = ["myList", "history", "progress"];
const sliceListeners: Record<Slice, Set<Listener>> = {
  myList: new Set(),
  history: new Set(),
  progress: new Set(),
};

/** Slices whose in-memory value differs from what is in localStorage. */
const dirtySlices = new Set<Slice>();
/** Coalescing window for deferred progress flushes (ms). */
const PROGRESS_FLUSH_MS = 1500;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * Set on pagehide (cleared on pageshow): progress writes flush
 * synchronously while unloading, so a player pagehide save that runs
 * after our own pagehide handler is still persisted before the page
 * goes away.
 */
let unloading = false;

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

function persistSlice(slice: Slice): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    storage.setItem(STORAGE_KEYS[slice], JSON.stringify(state[slice]));
    return true;
  } catch (err) {
    // QuotaExceededError (or storage unavailable mid-session). Caller keeps
    // the in-memory copy, so the session still works; flushPending()
    // retries once with a trimmed history.
    console.warn(`[nuvio library] Failed to persist ${slice}:`, err);
    return false;
  }
}

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/**
 * Synchronously writes every dirty slice (only those slices).
 * Returns true when the quota fallback trimmed history in memory, so
 * callers can notify history subscribers. On failure the unwritten
 * slices stay dirty and are retried on the next flush.
 */
function flushPending(): boolean {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (dirtySlices.size === 0) return false;
  if (!getStorage()) {
    // Session-only mode (storage blocked/unavailable): nothing can be
    // persisted, so drop the dirty flags instead of retrying forever.
    dirtySlices.clear();
    return false;
  }
  let failed = false;
  for (const slice of [...dirtySlices]) {
    if (persistSlice(slice)) dirtySlices.delete(slice);
    else failed = true;
  }
  if (!failed || state.history.length === 0) return false;
  // Quota fallback: history is newest-first, so keep only the newest half
  // (and retry once). In-memory state matches what was actually saved.
  state = { ...state, history: state.history.slice(0, Math.ceil(state.history.length / 2)) };
  snapshot = state;
  dirtySlices.add("history");
  for (const slice of [...dirtySlices]) {
    if (persistSlice(slice)) dirtySlices.delete(slice);
  }
  return true;
}

/**
 * Coalesce deferred progress writes into one flush per window. The
 * timer is NOT reset by later ticks, bounding unflushed progress to
 * PROGRESS_FLUSH_MS of playback (< one 5s player tick).
 */
function scheduleFlush(): void {
  if (flushTimer !== null) return;
  if (typeof setTimeout === "undefined") {
    flushPending();
    return;
  }
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (flushPending()) notify(["history"]);
  }, PROGRESS_FLUSH_MS);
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

function notify(changed: Slice[]): void {
  listeners.forEach((listener) => listener());
  for (const slice of changed) {
    sliceListeners[slice].forEach((listener) => listener());
  }
}

function changedSlices(prev: LibraryState, next: LibraryState): Slice[] {
  const changed: Slice[] = [];
  for (const slice of SLICES) {
    if (prev[slice] !== next[slice]) changed.push(slice);
  }
  return changed;
}

interface CommitOptions {
  /** Progress ticks: apply in memory now, persist on the coalesced flush. */
  deferProgress?: boolean;
}

function commit(next: LibraryState, options?: CommitOptions): void {
  const changed = changedSlices(state, next);
  if (changed.length === 0) return;
  state = next;
  snapshot = next;
  for (const slice of changed) dirtySlices.add(slice);
  const defer = options?.deferProgress === true && !unloading && !isDocumentHidden();
  if (defer) {
    // In-memory state and subscribers update immediately; only the
    // localStorage write is coalesced. Graceful exits flush
    // synchronously (pagehide / visibilitychange handlers below), and
    // while hidden/unloading this branch is skipped entirely.
    scheduleFlush();
    notify(changed);
    return;
  }
  if (flushPending() && !changed.includes("history")) changed.push("history");
  notify(changed);
}

export function getState(): LibraryState {
  return snapshot;
}

/** Subscribe to any library change. Returns an unsubscribe function. */
export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function subscribeToSlice(slice: Slice, listener: Listener): () => void {
  sliceListeners[slice].add(listener);
  return () => {
    sliceListeners[slice].delete(listener);
  };
}

/** React hook backed by useSyncExternalStore; re-renders on any mutation. */
export function useLibrary(): LibraryState {
  return useSyncExternalStore(subscribe, getState, getState);
}

// Slice hooks: structural sharing keeps each snapshot reference stable
// until that slice actually changes, so useSyncExternalStore bails out
// (Object.is) on unrelated mutations instead of re-rendering.

function getMyListSnapshot(): LibraryItem[] {
  return state.myList;
}

function subscribeMyList(listener: Listener): () => void {
  return subscribeToSlice("myList", listener);
}

/** My List only; does not re-render on history/progress changes. */
export function useMyList(): LibraryItem[] {
  return useSyncExternalStore(subscribeMyList, getMyListSnapshot, getMyListSnapshot);
}

function getHistorySnapshot(): HistoryItem[] {
  return state.history;
}

function subscribeHistory(listener: Listener): () => void {
  return subscribeToSlice("history", listener);
}

/** History only; does not re-render on myList/progress changes. */
export function useHistory(): HistoryItem[] {
  return useSyncExternalStore(subscribeHistory, getHistorySnapshot, getHistorySnapshot);
}

function getProgressSnapshot(): Record<string, ProgressEntry> {
  return state.progress;
}

function subscribeProgress(listener: Listener): () => void {
  return subscribeToSlice("progress", listener);
}

/** Progress record only; does not re-render on myList/history changes. */
export function useProgress(): Record<string, ProgressEntry> {
  return useSyncExternalStore(subscribeProgress, getProgressSnapshot, getProgressSnapshot);
}

/** Single progress entry; stable reference unless that entry changes. */
export function useProgressEntry(id: string): ProgressEntry | undefined {
  const subscribeEntry = useCallback(
    (listener: Listener) => subscribeToSlice("progress", listener),
    [],
  );
  const getEntrySnapshot = useCallback(() => state.progress[id], [id]);
  return useSyncExternalStore(subscribeEntry, getEntrySnapshot, getEntrySnapshot);
}

// Keep other tabs in sync: a write in one tab reloads the others.
// Flush first so our own coalesced (not yet persisted) progress is not
// discarded by the reload; the other tab then reloads our write.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key.startsWith(LIBRARY_STORAGE_PREFIX)) {
      flushPending();
      dirtySlices.clear();
      state = loadInitial();
      snapshot = state;
      notify(SLICES);
    }
  });
  // Graceful exits must not lose the coalesced progress window: flush
  // synchronously on pagehide and when the page becomes hidden
  // (backgrounded / tab switched / PWA suspended).
  window.addEventListener("pagehide", () => {
    unloading = true;
    flushPending();
  });
  window.addEventListener("pageshow", () => {
    unloading = false;
  });
  document.addEventListener("visibilitychange", () => {
    if (isDocumentHidden()) flushPending();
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
  const clampedPosition = Math.max(0, position);
  const clampedDuration = Math.max(0, duration);
  const merged = {
    title: meta?.title ?? previous?.title,
    poster: meta?.poster ?? previous?.poster,
    type: meta?.type ?? previous?.type,
    year: meta?.year ?? previous?.year,
    metaId: meta?.metaId ?? previous?.metaId,
    season: meta?.season ?? previous?.season,
    episode: meta?.episode ?? previous?.episode,
  };
  // No-op tick (e.g. the player's interval firing while paused with an
  // unchanged position): skip the commit, the subscriber wake-up and
  // the storage write entirely. updatedAt is intentionally left
  // unchanged — nothing about playback changed.
  if (
    previous &&
    previous.position === clampedPosition &&
    previous.duration === clampedDuration &&
    previous.title === merged.title &&
    previous.poster === merged.poster &&
    previous.type === merged.type &&
    previous.year === merged.year &&
    previous.metaId === merged.metaId &&
    previous.season === merged.season &&
    previous.episode === merged.episode
  ) {
    return previous;
  }
  const entry: ProgressEntry = {
    id,
    position: clampedPosition,
    duration: clampedDuration,
    updatedAt: Date.now(),
    ...merged,
  };
  commit(
    { ...state, progress: { ...state.progress, [id]: entry } },
    { deferProgress: true },
  );
  return entry;
}

export function removeProgress(id: string): void {
  if (!(id in state.progress)) return;
  const progress = { ...state.progress };
  delete progress[id];
  commit({ ...state, progress });
}

let continueWatchingCache: {
  progress: Record<string, ProgressEntry>;
  result: ProgressEntry[];
} | null = null;

/**
 * In-progress items only: started (position > 0), has a known duration,
 * and not finished (< 95% watched). Sorted most-recently-watched first.
 * Cached by progress-record identity: repeated calls with an unchanged
 * record return the same array reference instead of re-filtering/sorting.
 */
export function getContinueWatching(from: LibraryState = state): ProgressEntry[] {
  if (
    continueWatchingCache &&
    continueWatchingCache.progress === from.progress
  ) {
    return continueWatchingCache.result;
  }
  const result = Object.values(from.progress)
    .filter(
      (entry) =>
        entry.position > 0 &&
        entry.duration > 0 &&
        entry.position / entry.duration < 0.95,
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
  continueWatchingCache = { progress: from.progress, result };
  return result;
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
  // Copy lazily: a merge that changes nothing must not wake subscribers
  // or rewrite storage.
  let next: Record<string, ProgressEntry> | null = null;
  for (const entry of entries) {
    const current = (next ?? state.progress)[entry.id];
    if (!current || entry.updatedAt >= current.updatedAt) {
      const mergedEntry: ProgressEntry = {
        ...entry,
        title: entry.title ?? current?.title,
        poster: entry.poster ?? current?.poster,
        type: entry.type ?? current?.type,
        year: entry.year ?? current?.year,
        metaId: entry.metaId ?? current?.metaId,
        season: entry.season ?? current?.season,
        episode: entry.episode ?? current?.episode,
      };
      if (
        current &&
        mergedEntry.position === current.position &&
        mergedEntry.duration === current.duration &&
        mergedEntry.updatedAt === current.updatedAt &&
        mergedEntry.title === current.title &&
        mergedEntry.poster === current.poster &&
        mergedEntry.type === current.type &&
        mergedEntry.year === current.year &&
        mergedEntry.metaId === current.metaId &&
        mergedEntry.season === current.season &&
        mergedEntry.episode === current.episode
      ) {
        continue;
      }
      if (next === null) next = { ...state.progress };
      next[entry.id] = mergedEntry;
    }
  }
  if (next !== null) commit({ ...state, progress: next });
}

// ---------------------------------------------------------------------------
// Reset + export/import
// ---------------------------------------------------------------------------

export function clearAll(): void {
  // Cancel any coalesced flush first, otherwise a pending progress
  // write would resurrect the just-cleared keys.
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  dirtySlices.clear();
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
  state = { myList: [], history: [], progress: {} };
  snapshot = state;
  notify(SLICES);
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
