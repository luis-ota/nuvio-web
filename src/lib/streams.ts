import {
  addonSupportsResource,
  buildMagnetUrl,
  fetchStreams,
  fetchSubtitles,
  getOrderedStreamingServers,
  isWebPlayable,
  streamKind,
  type StreamKind,
} from './addon-client';
import { enabledAddons } from './addon-store';
import { getDemoMeta, isDemoId } from './demo';
import type { AddonSubtitle, Stream } from './types';

/* Streams aggregation across installed addons (+ demo).
   Only addons declaring the "stream" or "subtitles" resource are queried.
   Torrent-only streams are enriched with magnet links and, when a local
   Stremio Streaming Server is configured, resolved to playable HTTP URLs. */

export interface EnrichedStream extends Stream {
  addonName: string;
  addonManifestUrl?: string;
  kind: StreamKind;
  playable: boolean;
  badges: string[];
  seeders?: number;
  cleanTitle: string;
  fileSize?: string;
  magnetUrl?: string;
  playableUrl?: string;
  fallbackUrls?: string[];
}

/* Patterns are compiled once at module load. Test-only patterns carry no
   global/sticky flag, so repeated .test() calls never trip lastIndex state;
   the global patterns are only used through replace()/match(). */
const SEEDERS_EMOJI_RE = /👤\s*(\d+)/;
const SEEDERS_TEXT_RE = /seeders?\s*[:=]?\s*(\d+)/;
const FILE_SIZE_RE = /(?:💾\s*)?(\d+(?:\.\d+)?\s*(?:TB|GB|MB))\b/i;
const WHITESPACE_RUN_RE = /\s+/g;
const METADATA_LINE_RE = /^(?:👤|💾|⚙️|⚙|🔗|🌐|🎬|📺)/;
const INLINE_GLYPH_OR_SPACE_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\s]+/gu;
const ANY_WHITESPACE_RE = /\s/;
const DIGITS_ONLY_RE = /^\d+$/;
const RE_2160_OR_4K = /2160p|\b4k\b/;
const RE_UHD = /uhd/;
const RE_1080P = /1080p/;
const RE_FHD = /fhd/;
const RE_720P = /720p/;
const RE_HD_WORD = /\bhd\b/;
const RE_480P = /480p/;
const RE_DOLBY_VISION = /dolby\s*vision|\bdv\b/;
const RE_HDR10_PLUS = /hdr10\+/;
const RE_HDR10 = /hdr10/;
const RE_HLG = /\bhlg\b/;
const RE_HDR_WORD = /\bhdr\b/;
const RE_HDR_ANY = /hdr/;
const RE_REMUX = /remux/;
const RE_CACHED = /cached/;

function streamHaystack(stream: Stream): string {
  return `${stream.name ?? ''} ${stream.title ?? ''} ${stream.description ?? ''} ${stream.behaviorHints?.filename ?? ''}`.toLowerCase();
}

interface BadgesAndQuality {
  badges: string[];
  quality: number;
}

/* Quality badges and the base sort score share the same flag scans, so each
   title is regex-tested against the haystack exactly once here. */
function badgesAndQuality(haystack: string): BadgesAndQuality {
  const has2160Or4k = RE_2160_OR_4K.test(haystack);
  const has1080p = RE_1080P.test(haystack);
  const has720p = RE_720P.test(haystack);
  const has480p = RE_480P.test(haystack);
  const hasDolbyVision = RE_DOLBY_VISION.test(haystack);
  const hasHdr10Plus = RE_HDR10_PLUS.test(haystack);
  const hasHdr10 = hasHdr10Plus || RE_HDR10.test(haystack);
  const hasRemux = RE_REMUX.test(haystack);

  const badges: string[] = [];
  if (has2160Or4k || RE_UHD.test(haystack)) badges.push('4K');
  else if (has1080p || RE_FHD.test(haystack)) badges.push('1080p');
  else if (has720p || RE_HD_WORD.test(haystack)) badges.push('720p');
  else if (has480p) badges.push('480p');
  if (hasDolbyVision && badges.length < 4) badges.push('DV');
  if (badges.length < 4) {
    if (hasHdr10Plus) badges.push('HDR10+');
    else if (hasHdr10) badges.push('HDR10');
    else if (RE_HLG.test(haystack)) badges.push('HLG');
    else if (RE_HDR_WORD.test(haystack)) badges.push('HDR');
  }
  if (hasRemux && badges.length < 4) badges.push('REMUX');
  if (RE_CACHED.test(haystack) && badges.length < 4) badges.push('Cached');

  let quality = has2160Or4k ? 400 : has1080p ? 300 : has720p ? 200 : has480p ? 100 : 0;
  if (hasDolbyVision) quality += 40;
  // The old quality test /hdr10\+|hdr10|hdr/ matches iff "hdr" appears.
  if (hasHdr10 || RE_HDR_ANY.test(haystack)) quality += 25;
  if (hasRemux) quality += 15;
  return { badges, quality };
}

function extractSeeders(
  stream: Stream,
  rawTitleDesc: string,
  haystack: string,
): number | undefined {
  if (typeof stream.seeders === 'number' && Number.isFinite(stream.seeders)) {
    return stream.seeders;
  }
  const emojiMatch = rawTitleDesc.match(SEEDERS_EMOJI_RE);
  if (emojiMatch) {
    const parsed = Number(emojiMatch[1]);
    if (Number.isFinite(parsed)) return parsed;
  }
  const match = haystack.match(SEEDERS_TEXT_RE);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function extractFileSize(rawTitleDesc: string): string | undefined {
  const sizeMatch = rawTitleDesc.match(FILE_SIZE_RE);
  if (sizeMatch) {
    return sizeMatch[1].replace(WHITESPACE_RUN_RE, ' ').toUpperCase();
  }
  return undefined;
}

function stripGlyphsOrCollapseRun(match: string): string {
  // A maximal glyph/whitespace run: glyphs are removed, so any whitespace in
  // the run collapses to one space (matching strip-then-collapse order).
  return ANY_WHITESPACE_RE.test(match) ? ' ' : '';
}

function cleanStreamTitle(stream: Stream): string {
  const raw =
    stream.title ??
    stream.description ??
    stream.behaviorHints?.filename ??
    stream.name ??
    'Stream';
  const parts: string[] = [];
  let start = 0;
  for (;;) {
    const newline = raw.indexOf('\n', start);
    const line = (newline === -1 ? raw.slice(start) : raw.slice(start, newline)).trim();
    if (line && !METADATA_LINE_RE.test(line)) {
      // Remove inline emoji/symbol glyphs while keeping readable text.
      const cleaned = line.replace(INLINE_GLYPH_OR_SPACE_RE, stripGlyphsOrCollapseRun).trim();
      if (cleaned) parts.push(cleaned);
    }
    if (newline === -1) break;
    start = newline + 1;
  }
  return parts.length ? parts.join(' · ') : stream.name || 'Stream';
}

export function streamBadges(stream: Stream): string[] {
  return badgesAndQuality(streamHaystack(stream)).badges;
}

export interface AggregateResult {
  streams: EnrichedStream[];
  errors: string[];
}

interface ScoredStream {
  stream: EnrichedStream;
  score: number;
}

/** `tr=` query string from a stream's tracker sources (HTTP(S) only, deduped, max 6). */
function torrentTrackerQuery(sources: unknown): string {
  if (!Array.isArray(sources)) return '';
  const seen = new Set<string>();
  const params: string[] = [];
  for (const source of sources) {
    if (typeof source !== 'string' || seen.has(source)) continue;
    seen.add(source);
    let protocol: string;
    try {
      protocol = new URL(source).protocol;
    } catch {
      continue;
    }
    if (protocol !== 'http:' && protocol !== 'https:') continue;
    params.push(`tr=${encodeURIComponent(source)}`);
    if (params.length >= 6) break;
  }
  return params.join('&');
}

export async function aggregateStreams(
  type: string,
  id: string,
  demoStreams?: Stream[],
): Promise<AggregateResult> {
  const decorated: ScoredStream[] = [];
  const errors: string[] = [];

  const pushAll = (streams: Stream[], addonName: string, addonUrl?: string) => {
    // Streaming servers are resolved lazily once per batch. This loop never
    // awaits, so the list cannot change mid-batch; the next pushAll call
    // (after any awaits) re-reads it, matching per-stream resolution.
    let streamingServers: string[] | null = null;
    const torrentUrlsFor = (infoHash: string, fileIdx?: number, sources?: unknown): string[] => {
      if (streamingServers === null) streamingServers = getOrderedStreamingServers();
      const idx = typeof fileIdx === 'number' && Number.isFinite(fileIdx) ? fileIdx : 0;
      const encoded = encodeURIComponent(infoHash);
      // Forward HTTP(S) tracker sources to the in-browser VM guest only: its
      // Wisp transport cannot carry UDP trackers/DHT, so per-stream trackers
      // are often the only fast path to peers. External servers keep the
      // plain URL shape they already work with.
      const query = torrentTrackerQuery(sources);
      return streamingServers.map((server) => {
        const base = `${server}/${encoded}/${idx}`;
        return query && server.includes('__unkernel__') ? `${base}?${query}` : base;
      });
    };

    for (const s of streams) {
      const haystack = streamHaystack(s);
      const { badges, quality } = badgesAndQuality(haystack);
      const rawTitleDesc = `${s.title ?? ''} ${s.description ?? ''}`;
      const cleanTitle = cleanStreamTitle(s);
      const webPlayable = isWebPlayable(s);
      const torrentUrls = s.infoHash ? torrentUrlsFor(s.infoHash, s.fileIdx, s.sources) : [];
      const playableUrl = webPlayable ? s.url : torrentUrls[0];
      const fallbackUrls = !webPlayable && torrentUrls.length > 1 ? torrentUrls : undefined;
      const playable = Boolean(playableUrl);
      const magnetUrl = s.infoHash
        ? buildMagnetUrl(
            s.infoHash,
            cleanTitle,
            Array.isArray(s.sources) ? (s.sources as string[]) : undefined,
          )
        : undefined;

      const seeders = extractSeeders(s, rawTitleDesc, haystack);
      // Seeder-aware ranking: known-dead torrents (<5 seeders) drop below
      // healthy lower-resolution rows; healthy swarms get a capped bonus.
      const seederScore =
        seeders === undefined ? 0 : seeders < 5 ? -120 : Math.min(seeders, 200) / 5;
      decorated.push({
        // Playable always outranks torrent rows (same bonus as before).
        score: quality + (playable ? 1000 : 0) + seederScore,
        stream: {
          ...s,
          url: s.url ?? playableUrl,
          addonName,
          addonManifestUrl: addonUrl,
          kind: streamKind(s),
          playable,
          badges,
          seeders,
          cleanTitle,
          fileSize: extractFileSize(rawTitleDesc),
          magnetUrl,
          playableUrl,
          fallbackUrls,
        },
      });
    }
  };

  if (demoStreams) pushAll(demoStreams, 'Sample Streams');

  if (!isDemoId(id)) {
    const addons = enabledAddons().filter((a) =>
      addonSupportsResource(a.manifest, 'stream', type, id),
    );
    const results = await Promise.allSettled(
      addons.map((a) => fetchStreams(a.manifestUrl, type, id)),
    );
    results.forEach((result, i) => {
      const addon = addons[i];
      if (result.status === 'fulfilled') {
        pushAll(result.value, addon.manifest.name, addon.manifestUrl);
      } else if (result.reason instanceof Error) {
        errors.push(`${addon.manifest.name}: ${result.reason.message}`);
      }
    });
  } else if (!demoStreams) {
    // Demo meta-level streams (movies)
    const meta = getDemoMeta(id);
    if (meta?.streams) pushAll(meta.streams, 'Sample Streams');
  }

  // Decorate-sort-undecorate: scores were precomputed once per stream above,
  // instead of re-parsing both titles on every comparison.
  decorated.sort((a, b) => b.score - a.score);
  return { streams: decorated.map((item) => item.stream), errors };
}

export async function aggregateSubtitles(
  type: string,
  id: string,
): Promise<AddonSubtitle[]> {
  if (isDemoId(id)) return [];
  const addons = enabledAddons().filter((a) =>
    addonSupportsResource(a.manifest, 'subtitles', type, id),
  );
  const results = await Promise.allSettled(
    addons.map((a) => fetchSubtitles(a.manifestUrl, type, id)),
  );
  const seen = new Set<string>();
  const out: AddonSubtitle[] = [];
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const sub of r.value) {
      const key = `${sub.lang ?? ''}|${sub.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(sub);
    }
  }
  return out;
}

/** Episode ids in Stremio-land are often `{metaId}:{season}:{episode}`. */
export function metaIdFromVideoId(videoId: string): string {
  const lastColon = videoId.lastIndexOf(':');
  if (lastColon === -1) return videoId;
  const prevColon = videoId.lastIndexOf(':', lastColon - 1);
  if (prevColon === -1) return videoId;
  const season = videoId.slice(prevColon + 1, lastColon);
  const episode = videoId.slice(lastColon + 1);
  if (DIGITS_ONLY_RE.test(season) && DIGITS_ONLY_RE.test(episode)) {
    return videoId.slice(0, prevColon);
  }
  return videoId;
}
