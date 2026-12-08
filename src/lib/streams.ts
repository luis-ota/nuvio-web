import {
  fetchStreams,
  fetchSubtitles,
  isWebPlayable,
  streamKind,
  type StreamKind,
} from './addon-client';
import { enabledAddons } from './addon-store';
import { getDemoMeta, isDemoId } from './demo';
import type { AddonSubtitle, Stream } from './types';

/* Streams aggregation across installed addons (+ demo), per specs/06.
   Torrent-only streams are surfaced but marked not playable in a
   browser — the UI must explain this instead of failing silently. */

export interface EnrichedStream extends Stream {
  addonName: string;
  addonManifestUrl?: string;
  kind: StreamKind;
  playable: boolean;
  badges: string[];
  seeders?: number;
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
  const match = streamHaystack(stream).match(/seeders?\s*[:=]?\s*(\d+)/);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : undefined;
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

function qualityScore(stream: Stream): number {
  const haystack = streamHaystack(stream);
  let score = 0;
  if (/2160p|\b4k\b/.test(haystack)) score += 400;
  else if (/1080p/.test(haystack)) score += 300;
  else if (/720p/.test(haystack)) score += 200;
  else if (/480p/.test(haystack)) score += 100;
  if (/dolby\s*vision|\bdv\b/.test(haystack)) score += 40;
  if (/hdr10\+|hdr10|hdr/.test(haystack)) score += 25;
  if (/remux/.test(haystack)) score += 15;
  if (isWebPlayable(stream)) score += 1000; // playable always outranks torrent rows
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
      enriched.push({
        ...s,
        addonName,
        addonManifestUrl: addonUrl,
        kind: streamKind(s),
        playable: isWebPlayable(s),
        badges: streamBadges(s),
        seeders: extractSeeders(s),
      });
    }
  };

  if (demoStreams) pushAll(demoStreams, 'DEMO Samples');

  if (!isDemoId(id)) {
    const addons = enabledAddons();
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
    if (meta?.streams) pushAll(meta.streams, 'DEMO Samples');
  }

  enriched.sort((a, b) => qualityScore(b) - qualityScore(a));
  return { streams: enriched, errors };
}

export async function aggregateSubtitles(
  type: string,
  id: string,
): Promise<AddonSubtitle[]> {
  if (isDemoId(id)) return [];
  const addons = enabledAddons();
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
