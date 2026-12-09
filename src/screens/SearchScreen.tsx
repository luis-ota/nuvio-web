import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Search, X } from 'lucide-react';
import { PosterCard } from '../components/PosterCard';
import demoData from '../data/demo-catalog.json';
import { fetchCatalog } from '../lib/addon-client';
import { enabledAddons } from '../lib/addon-store';
import { demoMetaToPreview } from '../lib/demo';
import { metaPath, navigate } from '../lib/nav';
import type { CatalogMetaPreview, Meta } from '../lib/types';

const RECENTS_KEY = 'nuvio-web.v1.recents';
const QUICK_GENRES = [
  'Sci-Fi',
  'Animation',
  'Action',
  'Drama',
  'Comedy',
  'Thriller',
  'Documentary',
  'Fantasy',
];

const SEARCH_DEBOUNCE_MS = 150;
const RESULT_PAGE_SIZE = 48;
const CACHE_MAX_ENTRIES = 30;

type Filter = 'all' | 'movie' | 'series';

function loadRecents(): string[] {
  try {
    const raw = localStorage.getItem(RECENTS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string').slice(0, 10)
      : [];
  } catch {
    return [];
  }
}

function writeRecents(items: string[]): void {
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(items.slice(0, 10)));
  } catch {
    /* private browsing etc. — recents are best-effort */
  }
}

function withRecent(list: string[], query: string): string[] {
  const q = query.trim();
  if (!q) return list;
  const lower = q.toLowerCase();
  return [q, ...list.filter((r) => r.toLowerCase() !== lower)].slice(0, 10);
}

function withoutRecent(list: string[], query: string): string[] {
  const lower = query.toLowerCase();
  return list.filter((r) => r.toLowerCase() !== lower);
}

// Small in-memory LRU for merged results. Map insertion order doubles as
// recency order: reads/writes re-insert at the tail, overflow evicts the head.
const searchCache = new Map<string, CatalogMetaPreview[]>();

function cacheGet(key: string): CatalogMetaPreview[] | undefined {
  const value = searchCache.get(key);
  if (value) {
    searchCache.delete(key);
    searchCache.set(key, value);
  }
  return value;
}

function cacheSet(key: string, value: CatalogMetaPreview[]): void {
  searchCache.delete(key);
  searchCache.set(key, value);
  while (searchCache.size > CACHE_MAX_ENTRIES) {
    const oldest = searchCache.keys().next().value;
    if (oldest === undefined) break;
    searchCache.delete(oldest);
  }
}

// Cache keys include the enabled searchable-addon set so installing,
// removing, enabling, or reconfiguring an addon never serves stale results.
function addonSearchFingerprint(): string {
  return enabledAddons()
    .slice(0, 8)
    .map((addon) => {
      const searchCatalogs = (addon.manifest.catalogs ?? [])
        .filter((c) => (c.extra ?? []).some((e) => e.name === 'search'))
        .map((c) => `${c.type}/${c.id}`)
        .join(',');
      return `${addon.manifestUrl}#${searchCatalogs}`;
    })
    .join('|');
}

// Pre-normalized demo index, built lazily once. Mirrors searchDemo()
// semantics (case-insensitive substring on name or any genre) but avoids
// re-lowercasing every title/genre on every keystroke.
interface DemoIndexEntry {
  preview: CatalogMetaPreview;
  nameLower: string;
  genresLower: string[];
}

const demoFile = demoData as unknown as { metas: Meta[] };
let demoIndex: DemoIndexEntry[] | null = null;

function getDemoIndex(): DemoIndexEntry[] {
  if (!demoIndex) {
    demoIndex = demoFile.metas.map((meta) => ({
      preview: demoMetaToPreview(meta),
      nameLower: meta.name.toLowerCase(),
      genresLower: (meta.genres ?? []).map((g) => g.toLowerCase()),
    }));
  }
  return demoIndex;
}

function searchDemoIndexed(query: string): CatalogMetaPreview[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: CatalogMetaPreview[] = [];
  for (const entry of getDemoIndex()) {
    if (
      entry.nameLower.includes(q) ||
      entry.genresLower.some((g) => g.includes(q))
    ) {
      out.push(entry.preview);
    }
  }
  return out;
}

// Fans out to every searchable catalog, streaming each batch to onBatch as
// it lands instead of waiting for the slowest addon. Resolves true only
// when every task fulfilled and the signal was not aborted; failures are
// reported (not cached by the caller) so a retype can retry them.
async function searchAllAddons(
  query: string,
  signal: AbortSignal,
  onBatch: (items: CatalogMetaPreview[]) => void,
): Promise<boolean> {
  const addons = enabledAddons().slice(0, 8);
  const tasks: Promise<CatalogMetaPreview[]>[] = [];
  for (const addon of addons) {
    const catalogs = addon.manifest.catalogs ?? [];
    // Only query catalogs that explicitly declare a `search` extra.
    const withSearch = catalogs.filter((c) =>
      (c.extra ?? []).some((e) => e.name === 'search'),
    );
    for (const catalog of withSearch) {
      tasks.push(
        fetchCatalog(addon.manifestUrl, catalog.type, catalog.id, { search: query }, signal),
      );
    }
  }
  let complete = true;
  await Promise.all(
    tasks.map(async (task) => {
      try {
        onBatch(await task);
      } catch {
        complete = false;
      }
    }),
  );
  return complete && !signal.aborted;
}

type MetaSelectHandler = (meta: CatalogMetaPreview) => void;

// Memoized so typing in the search box (which re-renders this screen per
// keystroke) does not re-render every visible result card.
const SearchResultCard = memo(function SearchResultCard({
  meta,
  onSelect,
}: {
  meta: CatalogMetaPreview;
  onSelect: MetaSelectHandler;
}) {
  return (
    <PosterCard
      id={meta.id}
      layout="grid"
      title={meta.name}
      year={meta.releaseInfo ?? meta.year}
      posterUrl={
        meta.poster ??
        `https://picsum.photos/seed/${encodeURIComponent(meta.id)}/500/750`
      }
      rating={meta.imdbRating ?? meta.rating}
      onSelect={() => onSelect(meta)}
    />
  );
});

export default function SearchScreen({ initialQuery = '' }: { initialQuery?: string }) {
  const [input, setInput] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery.trim());
  const [filter, setFilter] = useState<Filter>('all');
  const [results, setResults] = useState<CatalogMetaPreview[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [recents, setRecents] = useState<string[]>(() => loadRecents());
  const [renderLimit, setRenderLimit] = useState(RESULT_PAGE_SIZE);
  const queryRef = useRef(query);
  const recentsRef = useRef(recents);

  useEffect(() => {
    queryRef.current = query;
  }, [query]);

  const commitRecents = useCallback((next: string[]) => {
    recentsRef.current = next;
    setRecents(next);
    writeRecents(next);
  }, []);

  const handleSelect = useCallback(
    (meta: CatalogMetaPreview) => {
      const q = queryRef.current.trim();
      if (q) commitRecents(withRecent(recentsRef.current, q));
      navigate(metaPath(meta.type, meta.id));
    },
    [commitRecents],
  );

  // Debounced search-as-you-type. 150ms keeps typing snappy; in-flight
  // queries are aborted below so a mid-word pause never queues stale work.
  useEffect(() => {
    const trimmed = input.trim();
    const timer = window.setTimeout(() => setQuery(trimmed), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [input]);

  useEffect(() => {
    if (!query) {
      setResults([]);
      setSearched(false);
      setLoading(false);
      setRenderLimit(RESULT_PAGE_SIZE);
      return;
    }
    const key = `${addonSearchFingerprint()}::${query.toLowerCase()}`;
    const cached = cacheGet(key);
    if (cached) {
      setResults(cached);
      setSearched(true);
      setLoading(false);
      setRenderLimit(RESULT_PAGE_SIZE);
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    setLoading(true);
    setSearched(true);
    setRenderLimit(RESULT_PAGE_SIZE);
    setResults([]);
    const seen = new Set<string>();
    const merged: CatalogMetaPreview[] = [];
    const mergeBatch = (items: CatalogMetaPreview[]) => {
      if (signal.aborted) return;
      let added = false;
      for (const meta of items) {
        const dedupKey = `${meta.type}|${meta.id}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        merged.push(meta);
        added = true;
      }
      if (added) setResults([...merged]);
    };
    // Demo hits paint immediately; addon batches append as they land.
    mergeBatch(searchDemoIndexed(query));
    void searchAllAddons(query, signal, mergeBatch)
      .then((complete) => {
        if (signal.aborted) return;
        if (complete) cacheSet(key, [...merged]);
        setLoading(false);
      })
      .catch(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [query]);

  const submit = () => {
    const q = input.trim();
    if (!q) return;
    commitRecents(withRecent(recentsRef.current, q));
    setQuery(q);
    (document.activeElement as HTMLElement | null)?.blur?.();
  };

  const applyQuickQuery = (q: string) => {
    setInput(q);
    setQuery(q);
    commitRecents(withRecent(recentsRef.current, q));
  };

  const visible = useMemo(
    () => (filter === 'all' ? results : results.filter((r) => r.type === filter)),
    [results, filter],
  );
  const rendered = useMemo(
    () => visible.slice(0, renderLimit),
    [visible, renderLimit],
  );

  return (
    <main className="px-4 pb-8 pt-safe">
      <header className="flex items-center gap-2.5 pt-4">
        <Search className="h-6 w-6 text-[var(--color-accent)]" aria-hidden="true" />
        <h1 className="text-2xl font-bold tracking-tight text-[var(--color-text)]">
          Search
        </h1>
      </header>

      <form
        className="mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="relative flex min-h-[48px] w-full items-center rounded-full bg-[var(--color-surface)] px-4 ring-1 ring-white/10 transition focus-within:ring-2 focus-within:ring-[var(--color-accent)]">
          <span className="sr-only">Search movies and series</span>
          <Search
            className="h-4 w-4 shrink-0 text-[var(--color-dim)]"
            aria-hidden="true"
          />
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            type="search"
            enterKeyHint="search"
            placeholder="Movies, series, genres..."
            className="min-h-[48px] w-full bg-transparent px-3 text-base text-[var(--color-text)] placeholder:text-[var(--color-dim)] focus:outline-none [&::-webkit-search-cancel-button]:hidden"
          />
          {input && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setInput('');
                setQuery('');
              }}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-surface-2)] text-[var(--color-text)] transition active:scale-95"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </label>
      </form>

      {!query && (
        <div className="mt-5 space-y-5">
          {recents.length > 0 && (
            <div>
              <div className="flex items-center justify-between">
                <p className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--color-dim)]">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  Recent searches
                </p>
                <button
                  type="button"
                  onClick={() => commitRecents([])}
                  className="text-xs font-medium text-[var(--color-dim)] hover:text-[var(--color-text)]"
                >
                  Clear all
                </button>
              </div>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {recents.map((recent) => (
                  <div
                    key={recent}
                    className="inline-flex min-h-[38px] items-center rounded-full border border-[var(--color-line)] bg-[var(--color-surface)] pl-3.5 pr-1.5"
                  >
                    <button
                      type="button"
                      onClick={() => applyQuickQuery(recent)}
                      className="text-sm text-[var(--color-text)]"
                    >
                      {recent}
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${recent}`}
                      onClick={() =>
                        commitRecents(withoutRecent(recentsRef.current, recent))
                      }
                      className="ml-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full text-[var(--color-dim)] hover:bg-white/10 hover:text-[var(--color-text)]"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div>
            <p className="text-sm font-medium text-[var(--color-dim)]">Browse by genre</p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {QUICK_GENRES.map((genre) => (
                <button
                  key={genre}
                  type="button"
                  onClick={() => applyQuickQuery(genre)}
                  className="inline-flex min-h-[38px] items-center rounded-full border border-[var(--color-line)] bg-[var(--color-surface)] px-3.5 text-sm text-[var(--color-text)] transition active:scale-[0.98] active:bg-[var(--color-surface-2)]"
                >
                  {genre}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {query && (
        <div className="mt-4 flex gap-2" role="tablist" aria-label="Filter by type">
          {(
            [
              ['all', 'All'],
              ['movie', 'Movies'],
              ['series', 'Series'],
            ] as Array<[Filter, string]>
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={filter === value}
              onClick={() => {
                setFilter(value);
                setRenderLimit(RESULT_PAGE_SIZE);
              }}
              className={`inline-flex min-h-[38px] items-center rounded-full border px-4 text-sm font-medium transition ${
                filter === value
                  ? 'border-transparent bg-[var(--color-accent)] text-[var(--color-accent-ink)]'
                  : 'border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-dim)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {loading && visible.length === 0 && (
        <div
          className="mt-5 grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6"
          aria-label="Searching"
        >
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="min-w-0">
              <div className="aspect-[2/3] animate-pulse rounded-[12px] bg-[var(--color-surface)]" />
              <div className="mt-2 h-3.5 w-3/4 animate-pulse rounded bg-[var(--color-surface)]" />
            </div>
          ))}
        </div>
      )}

      {!loading && searched && visible.length === 0 && (
        <div className="mt-10 rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-6 text-center">
          <p className="font-medium text-[var(--color-text)]">No results for "{query}"</p>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-snug text-[var(--color-dim)]">
            Try a different title or genre, or check that an addon with a search catalog is installed in Settings.
          </p>
        </div>
      )}

      {!loading && !searched && (
        <p className="mt-6 text-sm leading-snug text-[var(--color-dim)]">
          Search across your installed addons and the built-in demo catalog.
        </p>
      )}

      {visible.length > 0 && (
        <>
          {loading && (
            <p className="mt-3 text-sm text-[var(--color-dim)]" role="status">
              Searching addons...
            </p>
          )}
          <div className="mt-5 grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
            {rendered.map((meta) => (
              <SearchResultCard
                key={`${meta.type}|${meta.id}`}
                meta={meta}
                onSelect={handleSelect}
              />
            ))}
          </div>
          {renderLimit < visible.length && (
            <div className="mt-5 flex justify-center">
              <button
                type="button"
                onClick={() => setRenderLimit((n) => n + RESULT_PAGE_SIZE)}
                className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-line)] bg-[var(--color-surface)] px-5 text-sm font-medium text-[var(--color-text)] transition active:scale-[0.98] active:bg-[var(--color-surface-2)]"
              >
                Show more results
              </button>
            </div>
          )}
        </>
      )}
    </main>
  );
}
