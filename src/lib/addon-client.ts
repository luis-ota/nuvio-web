import type {
  AddonSubtitle,
  CatalogMetaPreview,
  Manifest,
  Meta,
  Stream,
} from './types';

/* Addon client.
   - Direct fetch by default; an optional user-configured CORS proxy
     template ("{url}" placeholder or prefix) can be set in Settings.
   - Every attempt has an 8s timeout so one slow/broken addon can never
     block the home screen (see specs/14 + specs/25); with proxies the
     whole fallback chain is capped by TOTAL_FETCH_BUDGET_MS instead of
     spending a full timeout per candidate.
   - Concurrent identical requests share one in-flight fetch, and
     manifests/catalogs/meta/subtitles are cached briefly in memory
     (see TTLs below). Streams are never TTL-cached: debrid URLs expire.
   - URLs are validated: https only, except http://localhost for dev.
     Addon URLs may carry user credentials (e.g. debrid keys in the
     config path) - never log them (see specs/29). */

export const ADDON_TIMEOUT_MS = 8000;
/** Worst-case wall time for one request including proxy fallbacks. */
const TOTAL_FETCH_BUDGET_MS = 16000;
/** Manifests change rarely mid-session; a long TTL removes repeat installs/syncs. */
const MANIFEST_TTL_MS = 10 * 60 * 1000;
/** Trending/top lists move on a minutes-to-hours scale; 60s covers back-nav and re-renders. */
const CATALOG_TTL_MS = 60000;
/** Synopsis/episode lists are effectively static over 2 minutes. */
const META_TTL_MS = 120000;
/** Subtitle lists for a given video do not change minute to minute. */
const SUBTITLES_TTL_MS = 120000;
const MAX_CACHE_ENTRIES = 200;
const PROXY_KEY = 'nuvio-web.v1.proxyTemplate';
const STREAMING_SERVER_KEY = 'nuvio-web.v1.streamingServerUrl';
const STREAMING_FALLBACKS_KEY = 'nuvio-web.v1.streamingServerFallbacks';

export const DEFAULT_LOCAL_STREAMING_SERVERS = [
  'https://local.strem.io:12470',
  'http://127.0.0.1:11470',
] as const;

function normalizeHttpUrl(raw: string): string | null {
  const cleaned = raw.trim().replace(/\/+$/, '');
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

let runtimeStreamingServer: string | null = null;
const streamingServerListeners = new Set<() => void>();

function notifyStreamingServers(): void {
  streamingServerListeners.forEach((fn) => fn());
}

export function subscribeStreamingServers(fn: () => void): () => void {
  streamingServerListeners.add(fn);
  return () => {
    streamingServerListeners.delete(fn);
  };
}

export function getRuntimeStreamingServer(): string | null {
  return runtimeStreamingServer;
}

export function setRuntimeStreamingServer(url: string | null): void {
  const next = url ? normalizeHttpUrl(url) : null;
  if (runtimeStreamingServer === next) return;
  runtimeStreamingServer = next;
  notifyStreamingServers();
}

export function getStreamingServerUrl(): string {
  try {
    return localStorage.getItem(STREAMING_SERVER_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setStreamingServerUrl(url: string): void {
  const normalized = normalizeHttpUrl(url);
  try {
    if (!normalized) {
      localStorage.removeItem(STREAMING_SERVER_KEY);
      return;
    }
    localStorage.setItem(STREAMING_SERVER_KEY, normalized);
  } catch {
    /* ignore invalid URL or unavailable storage */
  }
}

export function getStreamingServerFallbacks(): string[] {
  try {
    const raw = localStorage.getItem(STREAMING_FALLBACKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string')
      .map((item) => normalizeHttpUrl(item))
      .filter((item): item is string => Boolean(item))
      .slice(0, 3);
  } catch {
    return [];
  }
}

export function setStreamingServerFallbacks(urls: string[]): void {
  const clean = urls
    .map((u) => normalizeHttpUrl(u))
    .filter((u): u is string => Boolean(u))
    .slice(0, 3);
  try {
    if (clean.length === 0) {
      localStorage.removeItem(STREAMING_FALLBACKS_KEY);
      return;
    }
    localStorage.setItem(STREAMING_FALLBACKS_KEY, JSON.stringify(clean));
  } catch {
    /* ignore unavailable storage */
  }
}

export function getOrderedStreamingServers(): string[] {
  const primary = normalizeHttpUrl(getStreamingServerUrl());
  const fallbacks = getStreamingServerFallbacks();
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const candidate of [primary, runtimeStreamingServer, ...fallbacks]) {
    if (candidate && !seen.has(candidate)) {
      seen.add(candidate);
      ordered.push(candidate);
    }
  }
  return ordered;
}

export async function probeStreamingServer(
  baseUrl: string,
  timeoutMs = 2500,
): Promise<{ ok: boolean; latencyMs: number }> {
  const normalized = normalizeHttpUrl(baseUrl);
  if (!normalized) return { ok: false, latencyMs: 0 };
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const started = performance.now();
  try {
    const res = await fetch(`${normalized}/settings`, {
      method: 'GET',
      signal: controller.signal,
    });
    const latencyMs = Math.round(performance.now() - started);
    return { ok: res.ok, latencyMs };
  } catch {
    return { ok: false, latencyMs: Math.round(performance.now() - started) };
  } finally {
    window.clearTimeout(timer);
  }
}

export function resolveTorrentFallbackUrls(
  infoHash: string,
  fileIdx?: number,
): string[] {
  if (!infoHash) return [];
  const idx = typeof fileIdx === 'number' && Number.isFinite(fileIdx) ? fileIdx : 0;
  return getOrderedStreamingServers().map(
    (server) => `${server}/${encodeURIComponent(infoHash)}/${idx}`,
  );
}

export function resolveTorrentStreamUrl(
  infoHash: string,
  fileIdx?: number,
): string | null {
  const urls = resolveTorrentFallbackUrls(infoHash, fileIdx);
  return urls[0] ?? null;
}

export function buildMagnetUrl(
  infoHash: string,
  name?: string,
  sources?: string[],
): string {
  const params = new URLSearchParams();
  if (name) params.set('dn', name);
  if (Array.isArray(sources)) {
    for (const src of sources) {
      if (typeof src === 'string' && src.startsWith('tracker:')) {
        params.append('tr', src.slice('tracker:'.length));
      }
    }
  }
  const query = params.toString();
  return `magnet:?xt=urn:btih:${encodeURIComponent(infoHash)}${query ? `&${query}` : ''}`;
}

export function addonSupportsResource(
  manifest: Manifest,
  resource: 'catalog' | 'meta' | 'stream' | 'subtitles',
  type?: string,
  id?: string,
): boolean {
  if (!Array.isArray(manifest.resources) || manifest.resources.length === 0) {
    return resource === 'catalog' && Array.isArray(manifest.catalogs) && manifest.catalogs.length > 0;
  }
  for (const entry of manifest.resources) {
    const name = typeof entry === 'string' ? entry : entry?.name;
    if (name !== resource) continue;
    const types =
      typeof entry === 'object' && entry !== null && Array.isArray(entry.types)
        ? entry.types
        : manifest.types;
    if (type && Array.isArray(types) && types.length > 0 && !types.includes(type)) {
      continue;
    }
    const prefixes =
      typeof entry === 'object' && entry !== null && Array.isArray(entry.idPrefixes)
        ? entry.idPrefixes
        : manifest.idPrefixes;
    if (
      id &&
      Array.isArray(prefixes) &&
      prefixes.length > 0 &&
      !prefixes.some((prefix) => id.startsWith(prefix))
    ) {
      continue;
    }
    return true;
  }
  return false;
}

export function getProxyTemplate(): string {
  try {
    return localStorage.getItem(PROXY_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setProxyTemplate(template: string): void {
  try {
    if (template) localStorage.setItem(PROXY_KEY, template);
    else localStorage.removeItem(PROXY_KEY);
  } catch {
    /* storage unavailable — session-only behavior is acceptable */
  }
}

/** Validate + normalize an addon install URL to its manifest URL. */
export function normalizeManifestUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new Error('Paste an addon manifest URL to continue.');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('That does not look like a valid URL.');
  }
  const isLocalhost =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(isLocalhost && url.protocol === 'http:')) {
    throw new Error('Addon URLs must use https (http is allowed only on localhost).');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Addon URLs must use https.');
  }
  if (!url.pathname.endsWith('/manifest.json')) {
    throw new Error('Addon install links should end with manifest.json.');
  }
  return url.toString();
}

/** Base URL of an addon (manifestUrl minus the trailing manifest.json). */
export function addonBase(manifestUrl: string): string {
  return manifestUrl.replace(/\/manifest\.json(?:\?.*)?$/, '');
}

function parseProxyTemplates(raw = getProxyTemplate()): string[] {
  return raw
    .split(/[\n,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .slice(0, 3);
}

function applyProxyTemplate(url: string, template: string): string {
  return template.includes('{url}')
    ? template.replace('{url}', encodeURIComponent(url))
    : `${template.replace(/\/$/, '')}/${url}`;
}

async function fetchAttempt<T>(targetUrl: string, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(targetUrl, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`Addon request failed (${response.status}).`);
    }
    // Timer stays armed during body download/parse, so a trickling large
    // catalog is bounded by the same per-attempt timeout.
    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

function formatReachabilityError(url: string): Error {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    host = '';
  }
  if (host.includes('torrentio.strem.fun')) {
    return new Error(
      'Could not reach torrentio.strem.fun (often blocked by ISP/Google DNS in Brazil). Try enabling 1.1.1.1 DNS, adding a Cloudflare Worker proxy in Settings, or installing MediaFusion / Comet.',
    );
  }
  return new Error(
    'Could not reach this addon from the browser (DNS block or CORS restriction). Try configuring an HTTPS proxy or alternative addon in Settings.',
  );
}

async function fetchJsonWithFallbacks<T>(url: string): Promise<T> {
  const templates = parseProxyTemplates();
  const candidates = [url, ...templates.map((t) => applyProxyTemplate(url, t))];
  // The direct attempt keeps the full single-attempt timeout. Later
  // attempts fairly share whatever budget remains, so a direct attempt
  // that fails fast (e.g. DNS) leaves generous proxy time, while one
  // that burns the full 8s timeout cannot stretch the chain to 32s.
  const deadline = performance.now() + TOTAL_FETCH_BUDGET_MS;
  let lastError: unknown;

  for (let i = 0; i < candidates.length; i++) {
    const remainingMs = deadline - performance.now();
    if (remainingMs <= 0) break;
    const fairShareMs = Math.ceil(remainingMs / (candidates.length - i));
    const timeoutMs =
      i === 0
        ? Math.min(ADDON_TIMEOUT_MS, remainingMs)
        : Math.min(ADDON_TIMEOUT_MS, fairShareMs, remainingMs);
    try {
      return await fetchAttempt<T>(candidates[i], timeoutMs);
    } catch (err) {
      lastError = err;
      // Only fall back to proxy templates on network/CORS/timeout errors, not HTTP 4xx/5xx.
      const isTimeout = err instanceof DOMException && err.name === 'AbortError';
      const isNetwork = err instanceof TypeError;
      if (!isTimeout && !isNetwork) {
        throw err;
      }
    }
  }

  if (lastError instanceof DOMException && lastError.name === 'AbortError') {
    throw new Error('This addon took too long to respond. Try again or configure a proxy in Settings.');
  }
  if (lastError instanceof TypeError) {
    throw formatReachabilityError(url);
  }
  throw lastError instanceof Error ? lastError : new Error('Addon request failed.');
}

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

const ttlCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<unknown>>();

function readCache<T>(key: string): T | undefined {
  const entry = ttlCache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    ttlCache.delete(key);
    return undefined;
  }
  return entry.value as T;
}

function writeCache(key: string, value: unknown, ttlMs: number): void {
  const now = Date.now();
  // Re-insert so eviction order reflects latest write, and drop expired
  // entries so the bound applies to live data only.
  ttlCache.delete(key);
  for (const [k, entry] of ttlCache) {
    if (entry.expiresAt <= now) ttlCache.delete(k);
  }
  ttlCache.set(key, { value, expiresAt: now + ttlMs });
  while (ttlCache.size > MAX_CACHE_ENTRIES) {
    const oldest = ttlCache.keys().next().value;
    if (oldest === undefined) break;
    ttlCache.delete(oldest);
  }
}

/**
 * Await a shared request but let this caller detach early on abort.
 * The underlying fetch is deliberately signal-agnostic so one screen
 * unmounting cannot cancel the same URL still needed by another.
 */
function withCallerSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Cache-first, coalesced JSON fetch. Cache/dedupe keys are the URL
 * (plus a resource-kind prefix for the TTL cache). Only successful
 * producer results are cached; failures propagate and are never stored.
 */
function requestJson<T>(options: {
  url: string;
  cacheKey: string;
  ttlMs: number | null;
  signal?: AbortSignal;
  produce?: () => Promise<T>;
}): Promise<T> {
  const { url, cacheKey, ttlMs, signal } = options;
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  if (ttlMs !== null) {
    const cached = readCache<T>(cacheKey);
    if (cached !== undefined) {
      return withCallerSignal(Promise.resolve(cached), signal);
    }
  }

  let pending = inFlightRequests.get(url) as Promise<T> | undefined;
  if (!pending) {
    const produce = options.produce ?? (() => fetchJsonWithFallbacks<T>(url));
    pending = produce().then((value) => {
      if (ttlMs !== null) writeCache(cacheKey, value, ttlMs);
      return value;
    });
    inFlightRequests.set(url, pending);
    const cleanup = () => {
      if (inFlightRequests.get(url) === pending) inFlightRequests.delete(url);
    };
    pending.then(cleanup, cleanup);
  }
  return withCallerSignal(pending, signal);
}

export async function fetchManifest(manifestUrl: string): Promise<Manifest> {
  const manifest = await requestJson<Manifest>({
    url: manifestUrl,
    cacheKey: `manifest:${manifestUrl}`,
    ttlMs: MANIFEST_TTL_MS,
    produce: async () => {
      const fetched = await fetchJsonWithFallbacks<Manifest>(manifestUrl);
      if (!fetched || typeof fetched.name !== 'string') {
        throw new Error('That URL did not return a valid addon manifest.');
      }
      return fetched;
    },
  });
  // Shallow copy so callers cannot mutate the cached manifest.
  return { ...manifest };
}

function extraSegment(extra?: Record<string, string>): string {
  if (!extra || Object.keys(extra).length === 0) return '';
  const parts = Object.entries(extra)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
  return parts.length ? `/${parts.join('&')}` : '';
}

export async function fetchCatalog(
  manifestUrl: string,
  type: string,
  catalogId: string,
  extra?: Record<string, string>,
  signal?: AbortSignal,
): Promise<CatalogMetaPreview[]> {
  const url = `${addonBase(manifestUrl)}/catalog/${encodeURIComponent(type)}/${encodeURIComponent(catalogId)}${extraSegment(extra)}.json`;
  const data = await requestJson<{ metas?: CatalogMetaPreview[] }>({
    url,
    cacheKey: `catalog:${url}`,
    ttlMs: CATALOG_TTL_MS,
    signal,
  });
  // Copy so callers cannot mutate the cached array.
  return Array.isArray(data.metas) ? [...data.metas] : [];
}

export async function fetchMeta(
  manifestUrl: string,
  type: string,
  id: string,
  signal?: AbortSignal,
): Promise<Meta> {
  const url = `${addonBase(manifestUrl)}/meta/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;
  const meta = await requestJson<Meta>({
    url,
    cacheKey: `meta:${url}`,
    ttlMs: META_TTL_MS,
    signal,
    produce: async () => {
      const data = await fetchJsonWithFallbacks<{ meta: Meta }>(url);
      if (!data?.meta) throw new Error('This addon returned no details for that title.');
      return data.meta;
    },
  });
  // Shallow copy so callers cannot mutate the cached meta.
  return { ...meta };
}

export async function fetchStreams(
  manifestUrl: string,
  type: string,
  id: string,
  signal?: AbortSignal,
): Promise<Stream[]> {
  const url = `${addonBase(manifestUrl)}/stream/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;
  // No TTL cache: stream/debrid URLs expire quickly and torrent health
  // churns. In-flight dedupe still coalesces simultaneous callers.
  const data = await requestJson<{ streams?: Stream[] }>({
    url,
    cacheKey: `stream:${url}`,
    ttlMs: null,
    signal,
  });
  return Array.isArray(data.streams) ? [...data.streams] : [];
}

export async function fetchSubtitles(
  manifestUrl: string,
  type: string,
  id: string,
  signal?: AbortSignal,
): Promise<AddonSubtitle[]> {
  const url = `${addonBase(manifestUrl)}/subtitles/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;
  const data = await requestJson<{ subtitles?: AddonSubtitle[] }>({
    url,
    cacheKey: `subtitles:${url}`,
    ttlMs: SUBTITLES_TTL_MS,
    signal,
  });
  // Copy so callers cannot mutate the cached array.
  return Array.isArray(data.subtitles) ? [...data.subtitles] : [];
}

/** Is this stream playable directly in a browser (http(s) file/HLS URL)? */
export function isWebPlayable(stream: Stream): boolean {
  if (!stream.url) return false;
  try {
    const u = new URL(stream.url);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export type StreamKind = 'web' | 'torrent' | 'external' | 'youtube';

export function streamKind(stream: Stream): StreamKind {
  if (stream.url) return 'web';
  if (stream.ytId) return 'youtube';
  if (stream.infoHash) return 'torrent';
  if (stream.externalUrl) return 'external';
  return 'external';
}
