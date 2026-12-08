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

export function getStreamingServerUrl(): string {
  try {
    return localStorage.getItem(STREAMING_SERVER_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setStreamingServerUrl(url: string): void {
  const cleaned = url.trim().replace(/\/+$/, '');
  try {
    if (!cleaned) {
      localStorage.removeItem(STREAMING_SERVER_KEY);
      return;
    }
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return;
    }
    localStorage.setItem(STREAMING_SERVER_KEY, parsed.toString().replace(/\/+$/, ''));
  } catch {
    /* ignore invalid URL or unavailable storage */
  }
}

export function resolveTorrentStreamUrl(
  infoHash: string,
  fileIdx?: number,
): string | null {
  const server = getStreamingServerUrl();
  if (!server || !infoHash) return null;
  const idx = typeof fileIdx === 'number' && Number.isFinite(fileIdx) ? fileIdx : 0;
  return `${server.replace(/\/+$/, '')}/${encodeURIComponent(infoHash)}/${idx}`;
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

function proxied(url: string): string {
  const template = getProxyTemplate();
  if (!template) return url;
  return template.includes('{url}')
    ? template.replace('{url}', encodeURIComponent(url))
    : `${template.replace(/\/$/, '')}/${url}`;
}

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), ADDON_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    const response = await fetch(proxied(url), {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`Addon request failed (${response.status}).`);
    }
    return (await response.json()) as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('This addon took too long to respond. Try again or remove it.');
    }
    if (err instanceof TypeError) {
      // fetch() TypeError usually means CORS blocked the request.
      throw new Error(
        'Could not reach this addon from the browser (it may block cross-origin requests). Try adding a CORS proxy in Settings → Advanced.',
      );
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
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
