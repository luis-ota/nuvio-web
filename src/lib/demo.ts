import demoData from '../data/demo-catalog.json';
import type { CatalogMetaPreview, Meta, Stream } from './types';

/* Adapter for the built-in DEMO catalog.
   Lets the app work out-of-the-box with zero addons installed.
   All demo content is labeled DEMO; streams are public sample videos.

   The public API is deliberately synchronous: Home, Discover, Detail, and
   Search call these helpers during render or in effects. Lazy-loading the
   JSON would therefore force async changes in every consumer and flash an
   empty catalog for zero-addon users, so the static import stays. The
   catalog is slimmed instead, and every derived index below is precomputed
   once at module load rather than rebuilt per call. */

interface DemoCatalogEntry {
  type: string;
  id: string;
  name: string;
  extra?: Array<{
    name: string;
    isRequired?: boolean;
    options?: string[];
  }>;
  metas: string[];
}

interface DemoFile {
  catalogs: DemoCatalogEntry[];
  metas: Meta[];
}

const file = demoData as unknown as DemoFile;
const metaById = new Map(file.metas.map((m) => [m.id, m]));

export const DEMO_CATALOGS = file.catalogs;

export function demoMetaToPreview(meta: Meta): CatalogMetaPreview {
  return {
    id: meta.id,
    type: meta.type,
    name: meta.name,
    poster: meta.poster,
    background: meta.background,
    releaseInfo: meta.releaseInfo ?? (meta.year ? String(meta.year) : undefined),
    year: meta.year,
    rating: meta.rating ?? (meta.imdbRating ? Number(meta.imdbRating) : undefined),
    genres: meta.genres,
    description: meta.description,
  };
}

/* Precomputed indexes (the catalog is static for the lifetime of the page).
   Returned preview arrays are shared by reference; consumers treat them as
   read-only. */
const previewById = new Map(file.metas.map((m) => [m.id, demoMetaToPreview(m)]));

const catalogPreviews = new Map<string, CatalogMetaPreview[]>();
for (const catalog of file.catalogs) {
  catalogPreviews.set(
    catalog.id,
    catalog.metas
      .map((id) => previewById.get(id))
      .filter((p): p is CatalogMetaPreview => Boolean(p)),
  );
}

const genreFilteredPreviews = new Map<string, CatalogMetaPreview[]>();

const searchIndex = file.metas.map((m) => ({
  preview: previewById.get(m.id) as CatalogMetaPreview,
  nameLower: m.name.toLowerCase(),
  genresLower: (m.genres ?? []).map((g) => g.toLowerCase()),
}));

// Episode-id -> streams, first meta in file order wins (former scan precedence).
const episodeStreamsById = new Map<string, Stream[]>();
for (const meta of file.metas) {
  for (const episode of meta.videos ?? []) {
    if (
      episode.streams &&
      episode.streams.length > 0 &&
      !episodeStreamsById.has(episode.id)
    ) {
      episodeStreamsById.set(episode.id, episode.streams);
    }
  }
}

export function getDemoMetas(catalogId: string, genre?: string): CatalogMetaPreview[] {
  const normalizedGenre = genre?.trim().toLowerCase();
  if (!normalizedGenre || normalizedGenre === 'all') {
    return catalogPreviews.get(catalogId) ?? [];
  }
  const cacheKey = `${catalogId}|${normalizedGenre}`;
  let filtered = genreFilteredPreviews.get(cacheKey);
  if (!filtered) {
    filtered = (catalogPreviews.get(catalogId) ?? []).filter((p) =>
      (p.genres ?? []).some((g) => g.toLowerCase() === normalizedGenre),
    );
    genreFilteredPreviews.set(cacheKey, filtered);
  }
  return filtered;
}

export function getDemoMeta(id: string): Meta | undefined {
  return metaById.get(id);
}

export function getDemoStreamsForId(id: string): Stream[] {
  const direct = metaById.get(id);
  if (direct?.streams && direct.streams.length > 0) {
    return direct.streams;
  }
  const episodeStreams = episodeStreamsById.get(id);
  if (episodeStreams) {
    return episodeStreams;
  }
  return direct?.videos?.[0]?.streams ?? [];
}

export function isDemoId(id: string): boolean {
  return id.startsWith('demo:');
}

export function searchDemo(query: string): CatalogMetaPreview[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return searchIndex
    .filter(
      (entry) =>
        entry.nameLower.includes(q) || entry.genresLower.some((g) => g.includes(q)),
    )
    .map((entry) => entry.preview);
}

export const DEMO_HERO_IDS = [
  'demo:movie-sintel',
  'demo:series-orbit-and-ocean',
  'demo:movie-big-buck-bunny',
];

const heroMetasList = DEMO_HERO_IDS.map((id) => metaById.get(id)).filter(
  (m): m is Meta => Boolean(m),
);

export function getDemoHeroMetas(): Meta[] {
  return heroMetasList;
}
