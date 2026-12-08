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
   - Every request has an 8s timeout so one slow/broken addon can never
     block the home screen (see specs/14 + specs/25).
   - URLs are validated: https only, except http://localhost for dev.
     Addon URLs may carry user credentials (e.g. debrid keys in the
     config path) — never log them (see specs/29). */

export const ADDON_TIMEOUT_MS = 8000;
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

async function fetchAttempt<T>(targetUrl: string, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), ADDON_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    const response = await fetch(targetUrl, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`Addon request failed (${response.status}).`);
    }
    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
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

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const templates = parseProxyTemplates();
  const candidates = [url, ...templates.map((t) => applyProxyTemplate(url, t))];
  let lastError: unknown;

  for (const targetUrl of candidates) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      return await fetchAttempt<T>(targetUrl, signal);
    } catch (err) {
      lastError = err;
      // Only fall back to proxy templates on network/CORS/timeout errors, not HTTP 4xx/5xx or caller abort.
      if (signal?.aborted) throw err;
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

export async function fetchManifest(manifestUrl: string): Promise<Manifest> {
  const manifest = await fetchJson<Manifest>(manifestUrl);
  if (!manifest || typeof manifest.name !== 'string') {
    throw new Error('That URL did not return a valid addon manifest.');
  }
  return manifest;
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
  const data = await fetchJson<{ metas?: CatalogMetaPreview[] }>(url, signal);
  return Array.isArray(data.metas) ? data.metas : [];
}

export async function fetchMeta(
  manifestUrl: string,
  type: string,
  id: string,
  signal?: AbortSignal,
): Promise<Meta> {
  const url = `${addonBase(manifestUrl)}/meta/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;
  const data = await fetchJson<{ meta: Meta }>(url, signal);
  if (!data.meta) throw new Error('This addon returned no details for that title.');
  return data.meta;
}

export async function fetchStreams(
  manifestUrl: string,
  type: string,
  id: string,
  signal?: AbortSignal,
): Promise<Stream[]> {
  const url = `${addonBase(manifestUrl)}/stream/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;
  const data = await fetchJson<{ streams?: Stream[] }>(url, signal);
  return Array.isArray(data.streams) ? data.streams : [];
}

export async function fetchSubtitles(
  manifestUrl: string,
  type: string,
  id: string,
  signal?: AbortSignal,
): Promise<AddonSubtitle[]> {
  const url = `${addonBase(manifestUrl)}/subtitles/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;
  const data = await fetchJson<{ subtitles?: AddonSubtitle[] }>(url, signal);
  return Array.isArray(data.subtitles) ? data.subtitles : [];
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
