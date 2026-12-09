import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { Compass, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { PosterCard } from '../components/PosterCard';
import { fetchCatalog } from '../lib/addon-client';
import { useAddons } from '../lib/addon-store';
import { DEMO_CATALOGS, getDemoMetas } from '../lib/demo';
import { metaPath, navigate } from '../lib/nav';
import type { CatalogMetaPreview } from '../lib/types';

const PAGE_SIZE = 20;
const REVEAL_STEP = 36;
const CACHE_MAX_PAGES = 60;
const CARD_VISIBILITY_CLASS =
  '[content-visibility:auto] [contain-intrinsic-size:auto_260px]';

const MemoPosterCard = memo(PosterCard);

interface CacheEntry {
  metas: CatalogMetaPreview[];
  hasMore: boolean;
}

function dedupeById(
  metas: CatalogMetaPreview[],
  seen: Set<string>,
): CatalogMetaPreview[] {
  const fresh: CatalogMetaPreview[] = [];
  for (const meta of metas) {
    if (!seen.has(meta.id)) {
      seen.add(meta.id);
      fresh.push(meta);
    }
  }
  return fresh;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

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
  const [visibleCount, setVisibleCount] = useState(REVEAL_STEP);

  const cacheRef = useRef<Map<string, CacheEntry>>(new Map());
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const nextSkipRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const activeRef = useRef<{ option: CatalogOption; genre: string } | null>(null);
  const itemsRef = useRef<CatalogMetaPreview[]>([]);
  const visibleCountRef = useRef(REVEAL_STEP);
  const hasMoreRef = useRef(false);
  const metaTypeRef = useRef<Map<string, string>>(new Map());
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  itemsRef.current = items;
  visibleCountRef.current = visibleCount;
  hasMoreRef.current = hasMore;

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

  const handleSelect = useCallback((_event: ReactMouseEvent, id?: string) => {
    if (!id) return;
    const type =
      metaTypeRef.current.get(id) ?? activeRef.current?.option.type ?? 'movie';
    navigate(metaPath(type, id));
  }, []);

  useEffect(() => {
    const map = new Map<string, string>();
    for (const meta of items) {
      if (meta.type) map.set(meta.id, meta.type);
    }
    metaTypeRef.current = map;
  }, [items]);

  const fetchPage = useCallback(
    async (
      option: CatalogOption,
      skip: number,
      genre: string,
      signal: AbortSignal,
      force: boolean,
    ): Promise<CacheEntry> => {
      const key = `${option.key}|${genre}|${skip}`;
      if (!force) {
        const hit = cacheRef.current.get(key);
        if (hit) {
          cacheRef.current.delete(key);
          cacheRef.current.set(key, hit);
          return hit;
        }
      }
      let entry: CacheEntry;
      if (option.isDemo) {
        const all = getDemoMetas(option.catalogId, genre || undefined);
        entry = { metas: all.slice(skip), hasMore: false };
      } else {
        const extra: Record<string, string> = {};
        if (skip > 0) extra.skip = String(skip);
        if (genre) extra.genre = genre;
        const metas = await fetchCatalog(
          option.addonManifestUrl ?? '',
          option.type,
          option.catalogId,
          Object.keys(extra).length > 0 ? extra : undefined,
          signal,
        );
        entry = { metas, hasMore: metas.length >= PAGE_SIZE };
      }
      cacheRef.current.delete(key);
      cacheRef.current.set(key, entry);
      while (cacheRef.current.size > CACHE_MAX_PAGES) {
        const oldest = cacheRef.current.keys().next().value;
        if (oldest === undefined) break;
        cacheRef.current.delete(oldest);
      }
      return entry;
    },
    [],
  );

  const applyFirstPage = useCallback(
    async (option: CatalogOption, genre: string, force: boolean) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++seqRef.current;
      const isCurrent = () =>
        seqRef.current === seq && !controller.signal.aborted;
      activeRef.current = { option, genre };
      loadingMoreRef.current = false;
      setLoadingMore(false);

      const cacheKey = `${option.key}|${genre}|0`;
      const cached = force ? undefined : cacheRef.current.get(cacheKey);
      if (cached) {
        cacheRef.current.delete(cacheKey);
        cacheRef.current.set(cacheKey, cached);
        nextSkipRef.current = cached.metas.length;
        setItems(dedupeById(cached.metas, new Set()));
        setHasMore(cached.hasMore);
        setVisibleCount(REVEAL_STEP);
        setError(null);
        setLoading(false);
        return;
      }

      setLoading(true);
      setError(null);
      setItems([]);
      setHasMore(false);
      setVisibleCount(REVEAL_STEP);
      nextSkipRef.current = 0;
      try {
        const entry = await fetchPage(option, 0, genre, controller.signal, force);
        if (!isCurrent()) return;
        nextSkipRef.current = entry.metas.length;
        setItems(dedupeById(entry.metas, new Set()));
        setHasMore(entry.hasMore);
        setVisibleCount(REVEAL_STEP);
      } catch (err) {
        if (!isCurrent() || isAbortError(err)) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Could not load this catalog. Try again in a moment.',
        );
      } finally {
        if (seqRef.current === seq) setLoading(false);
      }
    },
    [fetchPage],
  );

  useEffect(() => {
    if (!selected) return;
    activeRef.current = { option: selected, genre: activeGenre };
    try {
      localStorage.setItem('nuvio-web.v1.lastCatalog', selected.key);
    } catch {
      /* ignore */
    }
    void applyFirstPage(selected, activeGenre, false);
    return () => {
      abortRef.current?.abort();
    };
  }, [selected, activeGenre, applyFirstPage]);

  const loadMore = useCallback(async () => {
    const active = activeRef.current;
    if (!active || loadingMoreRef.current) return;
    if (visibleCountRef.current < itemsRef.current.length) {
      setVisibleCount((v) =>
        Math.min(itemsRef.current.length, v + REVEAL_STEP),
      );
      return;
    }
    if (!hasMoreRef.current) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = seqRef.current;
    const skip = nextSkipRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const entry = await fetchPage(
        active.option,
        skip,
        active.genre,
        controller.signal,
        false,
      );
      if (controller.signal.aborted || seqRef.current !== seq) return;
      const seen = new Set(itemsRef.current.map((m) => m.id));
      const fresh = dedupeById(entry.metas, seen);
      nextSkipRef.current = skip + entry.metas.length;
      if (fresh.length > 0) {
        setItems((prev) => [...prev, ...fresh]);
      }
      setHasMore(entry.hasMore);
      setVisibleCount((v) => v + fresh.length);
    } catch (err) {
      if (controller.signal.aborted || seqRef.current !== seq || isAbortError(err)) {
        return;
      }
      setHasMore(false);
    } finally {
      if (seqRef.current === seq) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [fetchPage]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || loading) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        if (visibleCount < items.length) {
          setVisibleCount((v) => Math.min(items.length, v + REVEAL_STEP));
        } else if (hasMore && !loadingMore) {
          void loadMore();
        }
      },
      { rootMargin: '600px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [loading, loadingMore, hasMore, visibleCount, items.length, loadMore]);

  const visibleItems = useMemo(
    () => items.slice(0, visibleCount),
    [items, visibleCount],
  );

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
            onClick={() =>
              selected && void applyFirstPage(selected, activeGenre, true)
            }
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
          {visibleItems.map((meta) => (
            <MemoPosterCard
              key={`${selectedKey}|${activeGenre}|${meta.id}`}
              className={CARD_VISIBILITY_CLASS}
              id={meta.id}
              layout="grid"
              title={meta.name}
              year={meta.releaseInfo ?? meta.year}
              posterUrl={
                meta.poster ??
                `https://picsum.photos/seed/${encodeURIComponent(meta.id)}/500/750`
              }
              rating={meta.imdbRating ?? meta.rating}
              onSelect={handleSelect}
            />
          ))}
        </div>
      )}

      {!loading && items.length > 0 && (
        <div ref={sentinelRef} aria-hidden="true" className="h-px w-full" />
      )}

      {!loading &&
        items.length > 0 &&
        (hasMore || visibleCount < items.length) && (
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
