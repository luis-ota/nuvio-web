import { useCallback, useEffect, useMemo, useState } from 'react';
import { Compass, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { PosterCard } from '../components/PosterCard';
import { fetchCatalog } from '../lib/addon-client';
import { useAddons } from '../lib/addon-store';
import { DEMO_CATALOGS, getDemoMetas } from '../lib/demo';
import { metaPath, navigate } from '../lib/nav';
import type { CatalogMetaPreview } from '../lib/types';

interface CatalogOption {
  key: string;
  label: string;
  source: string;
  addonManifestUrl?: string;
  type: string;
  catalogId: string;
  isDemo: boolean;
  genres: string[];
}

export default function DiscoverScreen({ catKey }: { catKey?: string }) {
  const addons = useAddons();
  const [items, setItems] = useState<CatalogMetaPreview[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedGenre, setSelectedGenre] = useState<string>('');

  const options = useMemo<CatalogOption[]>(() => {
    const out: CatalogOption[] = [];
    for (const c of DEMO_CATALOGS) {
      const genreExtra = (c.extra ?? []).find((e) => e.name === 'genre');
      out.push({
        key: `demo|${c.id}`,
        label: c.name,
        source: 'DEMO',
        type: c.type,
        catalogId: c.id,
        isDemo: true,
        genres: genreExtra?.options ?? [],
      });
    }
    addons
      .filter((a) => a.enabled)
      .forEach((addon) => {
        (addon.manifest.catalogs ?? []).forEach((catalog) => {
          const genreExtra = (catalog.extra ?? []).find((e) => e.name === 'genre');
          out.push({
            key: `${addon.manifestUrl}|${catalog.type}|${catalog.id}`,
            label: catalog.name ?? catalog.id,
            source: addon.manifest.name,
            addonManifestUrl: addon.manifestUrl,
            type: catalog.type,
            catalogId: catalog.id,
            isDemo: false,
            genres: genreExtra?.options ?? [],
          });
        });
      });
    return out;
  }, [addons]);

  const selectedKey = useMemo(() => {
    if (options.length === 0) return '';
    if (catKey) {
      const byKey = options.find((o) => o.key === catKey);
      if (byKey) return byKey.key;
      // Legacy format from Home "View all": `${type}|${catalogId}|${addonName}`
      const byLegacy = options.find(
        (o) => `${o.type}|${o.catalogId}|${o.source}` === catKey,
      );
      if (byLegacy) return byLegacy.key;
    }
    try {
      const saved = localStorage.getItem('nuvio-web.v1.lastCatalog');
      if (saved && options.some((o) => o.key === saved)) return saved;
    } catch {
      /* ignore */
    }
    return options[0].key;
  }, [options, catKey]);

  const selected = options.find((o) => o.key === selectedKey);

  // Reset genre filter when switching catalogs if the new catalog doesn't support it
  useEffect(() => {
    if (!selected) return;
    if (selectedGenre && !selected.genres.includes(selectedGenre)) {
      setSelectedGenre('');
    }
  }, [selected, selectedGenre]);

  const activeGenre =
    selected && selectedGenre && selected.genres.includes(selectedGenre)
      ? selectedGenre
      : '';

  const load = useCallback(
    async (option: CatalogOption, skip: number, genre: string) => {
      if (option.isDemo) {
        const metas = getDemoMetas(option.catalogId, genre || undefined);
        setItems(skip === 0 ? metas : metas.slice(skip));
        setHasMore(false);
        return;
      }
      const extra: Record<string, string> = {};
      if (skip > 0) extra.skip = String(skip);
      if (genre) extra.genre = genre;
      const metas = await fetchCatalog(
        option.addonManifestUrl ?? '',
        option.type,
        option.catalogId,
        Object.keys(extra).length > 0 ? extra : undefined,
      );
      setItems((prev) => (skip === 0 ? metas : [...prev, ...metas]));
      setHasMore(metas.length >= 20);
    },
    [],
  );

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setItems([]);
    try {
      localStorage.setItem('nuvio-web.v1.lastCatalog', selected.key);
    } catch {
      /* ignore */
    }
    load(selected, 0, activeGenre)
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'Could not load this catalog. Try again in a moment.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected, activeGenre, load]);

  const loadMore = async () => {
    if (!selected || loadingMore) return;
    setLoadingMore(true);
    try {
      await load(selected, items.length, activeGenre);
    } catch {
      setHasMore(false);
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <main className="px-4 pb-8 pt-safe">
      <header className="flex items-center gap-2.5 pt-4">
        <Compass className="h-6 w-6 text-[var(--color-accent)]" aria-hidden="true" />
        <h1 className="text-2xl font-bold tracking-tight text-[var(--color-text)]">
          Discover
        </h1>
      </header>

      {/* Catalog selector */}
      <div className="no-scrollbar -mx-4 mt-4 flex gap-2 overflow-x-auto px-4 pb-1">
        {options.map((option) => {
          const active = option.key === selectedKey;
          return (
            <button
              key={option.key}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setSelectedGenre('');
                navigate(`/discover?cat=${encodeURIComponent(option.key)}`);
              }}
              className={`inline-flex min-h-[40px] shrink-0 items-center rounded-full border px-4 text-sm font-medium transition ${
                active
                  ? 'border-transparent bg-[var(--color-accent)] text-[var(--color-accent-ink)]'
                  : 'border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-text)] active:bg-[var(--color-surface-2)]'
              }`}
            >
              {option.label}
              <span
                className={
                  active
                    ? 'ml-2 text-xs opacity-70'
                    : 'ml-2 text-xs text-[var(--color-dim)]'
                }
              >
                {option.source}
              </span>
            </button>
          );
        })}
      </div>

      {/* Genre filter chips */}
      {selected && selected.genres.length > 0 && (
        <div
          className="no-scrollbar -mx-4 mt-2.5 flex items-center gap-2 overflow-x-auto px-4 pb-1"
          role="group"
          aria-label="Filter by genre"
        >
          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--color-dim)]">
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            Genre
          </span>
          <button
            type="button"
            aria-pressed={activeGenre === ''}
            onClick={() => setSelectedGenre('')}
            className={`inline-flex min-h-[34px] shrink-0 items-center rounded-full border px-3.5 text-xs font-medium transition ${
              activeGenre === ''
                ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/15 text-[var(--color-text)]'
                : 'border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-dim)]'
            }`}
          >
            All
          </button>
          {selected.genres.map((genre) => {
            const isGenreActive = activeGenre === genre;
            return (
              <button
                key={genre}
                type="button"
                aria-pressed={isGenreActive}
                onClick={() => setSelectedGenre(isGenreActive ? '' : genre)}
                className={`inline-flex min-h-[34px] shrink-0 items-center rounded-full border px-3.5 text-xs font-medium transition ${
                  isGenreActive
                    ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/15 text-[var(--color-text)]'
                    : 'border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-dim)]'
                }`}
              >
                {genre}
              </button>
            );
          })}
        </div>
      )}

      {loading && (
        <div
          className="mt-5 grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6"
          aria-label="Loading catalog"
        >
          {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
            <div key={i} className="min-w-0">
              <div className="aspect-[2/3] animate-pulse rounded-[12px] bg-[var(--color-surface)]" />
              <div className="mt-2 h-3.5 w-3/4 animate-pulse rounded bg-[var(--color-surface)]" />
            </div>
          ))}
        </div>
      )}

      {error && !loading && (
        <div className="mt-6 rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-5">
          <p className="font-medium text-[var(--color-text)]">Could not load this catalog</p>
          <p className="mt-1 text-sm text-[var(--color-dim)]">{error}</p>
          <button
            type="button"
            onClick={() => selected && void load(selected, 0, activeGenre)}
            className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-2xl bg-[var(--color-accent)] px-5 text-sm font-semibold text-[var(--color-accent-ink)]"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Try again
          </button>
        </div>
      )}

      {!loading && !error && items.length === 0 && (
        <p className="mt-8 text-sm text-[var(--color-dim)]">
          Nothing in this catalog yet. Try another genre or catalog above.
        </p>
      )}

      {!loading && items.length > 0 && (
        <div className="mt-5 grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
          {items.map((meta) => (
            <PosterCard
              key={`${selectedKey}|${meta.id}`}
              id={meta.id}
              layout="grid"
              title={meta.name}
              year={meta.releaseInfo ?? meta.year}
              posterUrl={
                meta.poster ??
                `https://picsum.photos/seed/${encodeURIComponent(meta.id)}/500/750`
              }
              rating={meta.imdbRating ?? meta.rating}
              onSelect={() =>
                navigate(metaPath(meta.type || selected?.type || 'movie', meta.id))
              }
            />
          ))}
        </div>
      )}

      {hasMore && !loading && (
        <button
          type="button"
          onClick={() => void loadMore()}
          disabled={loadingMore}
          className="mt-6 inline-flex min-h-[48px] w-full items-center justify-center rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] text-sm font-medium text-[var(--color-text)] transition active:bg-[var(--color-surface-2)] disabled:opacity-50"
        >
          {loadingMore ? 'Loading...' : 'Load more'}
        </button>
      )}
    </main>
  );
}
