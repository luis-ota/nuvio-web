import {
  addonSupportsResource,
  buildMagnetUrl,
  fetchStreams,
  fetchSubtitles,
  isWebPlayable,
  resolveTorrentFallbackUrls,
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

function streamHaystack(stream: Stream): string {
  return [
    stream.name ?? '',
    stream.title ?? '',
    stream.description ?? '',
    stream.behaviorHints?.filename ?? '',
  ]
    .join(' ')
    .toLowerCase();
}

function extractSeeders(stream: Stream): number | undefined {
  if (typeof stream.seeders === 'number' && Number.isFinite(stream.seeders)) {
    return stream.seeders;
  }
  const raw = `${stream.title ?? ''} ${stream.description ?? ''}`;
  const emojiMatch = raw.match(/👤\s*(\d+)/);
  if (emojiMatch) {
    const parsed = Number(emojiMatch[1]);
    if (Number.isFinite(parsed)) return parsed;
  }
  const match = streamHaystack(stream).match(/seeders?\s*[:=]?\s*(\d+)/);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function extractFileSize(stream: Stream): string | undefined {
  const raw = `${stream.title ?? ''} ${stream.description ?? ''}`;
  const sizeMatch = raw.match(/(?:💾\s*)?(\d+(?:\.\d+)?\s*(?:TB|GB|MB))\b/i);
  if (sizeMatch) {
    return sizeMatch[1].replace(/\s+/g, ' ').toUpperCase();
  }
  return undefined;
}

function cleanStreamTitle(stream: Stream): string {
  const raw =
    stream.title ??
    stream.description ??
    stream.behaviorHints?.filename ??
    stream.name ??
    'Stream';
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      // Drop Torrentio metadata-only lines that start with seeder/size/tracker glyphs
      if (/^(?:👤|💾|⚙️|⚙|🔗|🌐|🎬|📺)/.test(line)) return false;
      return true;
    })
    .map((line) =>
      line
        // Remove inline emoji/symbol glyphs while keeping readable text
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean);

  return lines.join(' · ') || stream.name || 'Stream';
}

export function streamBadges(stream: Stream): string[] {
  const haystack = streamHaystack(stream);
  const badges: string[] = [];
  const push = (b: string) => {
    if (!badges.includes(b) && badges.length < 4) badges.push(b);
  };
  if (/2160p|\b4k\b|uhd/.test(haystack)) push('4K');
  else if (/1080p|fhd/.test(haystack)) push('1080p');
  else if (/720p|hd\b/.test(haystack)) push('720p');
  else if (/480p/.test(haystack)) push('480p');
  if (/dolby\s*vision|\bdv\b/.test(haystack)) push('DV');
  if (/hdr10\+/.test(haystack)) push('HDR10+');
  else if (/hdr10/.test(haystack)) push('HDR10');
  else if (/\bhlg\b/.test(haystack)) push('HLG');
  else if (/\bhdr\b/.test(haystack)) push('HDR');
  if (/remux/.test(haystack)) push('REMUX');
  if (/cached/.test(haystack)) push('Cached');
  return badges;
}

function qualityScore(stream: Stream, playable: boolean): number {
  const haystack = streamHaystack(stream);
  let score = 0;
  if (/2160p|\b4k\b/.test(haystack)) score += 400;
  else if (/1080p/.test(haystack)) score += 300;
  else if (/720p/.test(haystack)) score += 200;
  else if (/480p/.test(haystack)) score += 100;
  if (/dolby\s*vision|\bdv\b/.test(haystack)) score += 40;
  if (/hdr10\+|hdr10|hdr/.test(haystack)) score += 25;
  if (/remux/.test(haystack)) score += 15;
  if (playable) score += 1000; // playable always outranks torrent rows
  return score;
}

export interface AggregateResult {
  streams: EnrichedStream[];
  errors: string[];
}

export async function aggregateStreams(
  type: string,
  id: string,
  demoStreams?: Stream[],
): Promise<AggregateResult> {
  const enriched: EnrichedStream[] = [];
  const errors: string[] = [];

  const pushAll = (streams: Stream[], addonName: string, addonUrl?: string) => {
    for (const s of streams) {
      const cleanTitle = cleanStreamTitle(s);
      const torrentUrls = s.infoHash
        ? resolveTorrentFallbackUrls(s.infoHash, s.fileIdx)
        : [];
      const playableUrl = isWebPlayable(s)
        ? s.url
        : torrentUrls[0];
      const fallbackUrls = !isWebPlayable(s) && torrentUrls.length > 1
        ? torrentUrls
        : undefined;
      const playable = Boolean(playableUrl);
      const magnetUrl = s.infoHash
        ? buildMagnetUrl(
            s.infoHash,
            cleanTitle,
            Array.isArray(s.sources) ? (s.sources as string[]) : undefined,
          )
        : undefined;

      enriched.push({
        ...s,
        url: s.url ?? playableUrl,
        addonName,
        addonManifestUrl: addonUrl,
        kind: streamKind(s),
        playable,
        badges: streamBadges(s),
        seeders: extractSeeders(s),
        cleanTitle,
        fileSize: extractFileSize(s),
        magnetUrl,
        playableUrl,
        fallbackUrls,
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

  enriched.sort(
    (a, b) => qualityScore(b, b.playable) - qualityScore(a, a.playable),
  );
  return { streams: enriched, errors };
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
  const parts = videoId.split(':');
  if (parts.length >= 3) {
    const lastTwo = parts.slice(-2);
    if (lastTwo.every((p) => /^\d+$/.test(p))) {
      return parts.slice(0, -2).join(':');
    }
  }
  return videoId;
}
