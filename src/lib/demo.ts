import demoData from '../data/demo-catalog.json';
import type { CatalogMetaPreview, Meta, Stream } from './types';

/* Adapter for the built-in DEMO catalog.
   Lets the app work out-of-the-box with zero addons installed.
   All demo content is labeled DEMO; streams are public sample videos. */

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

export function getDemoMetas(catalogId: string, genre?: string): CatalogMetaPreview[] {
  const catalog = file.catalogs.find((c) => c.id === catalogId);
  if (!catalog) return [];
  const normalizedGenre = genre?.trim().toLowerCase();
  return catalog.metas
    .map((id) => metaById.get(id))
    .filter((m): m is Meta => Boolean(m))
    .filter(
      (m) =>
        !normalizedGenre ||
        normalizedGenre === 'all' ||
        (m.genres ?? []).some((g) => g.toLowerCase() === normalizedGenre),
    )
    .map(demoMetaToPreview);
}

export function getDemoMeta(id: string): Meta | undefined {
  return metaById.get(id);
}

export function getDemoStreamsForId(id: string): Stream[] {
  const direct = metaById.get(id);
  if (direct?.streams && direct.streams.length > 0) {
    return direct.streams;
  }
  for (const meta of file.metas) {
    const ep = meta.videos?.find((v) => v.id === id);
    if (ep?.streams && ep.streams.length > 0) {
      return ep.streams;
    }
  }
  if (direct?.videos && direct.videos.length > 0) {
    return direct.videos[0].streams ?? [];
  }
  return [];
}

export function isDemoId(id: string): boolean {
  return id.startsWith('demo:');
}

export function searchDemo(query: string): CatalogMetaPreview[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return file.metas
    .filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        (m.genres ?? []).some((g) => g.toLowerCase().includes(q)),
    )
    .map(demoMetaToPreview);
}

export const DEMO_HERO_IDS = [
  'demo:movie-sintel',
  'demo:series-orbit-and-ocean',
  'demo:movie-big-buck-bunny',
];

export function getDemoHeroMetas(): Meta[] {
  return DEMO_HERO_IDS.map((id) => metaById.get(id)).filter(
    (m): m is Meta => Boolean(m),
  );
}
