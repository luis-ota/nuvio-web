import { useEffect, useRef, useState } from 'react';
import { Clock, Search, X } from 'lucide-react';
import { PosterCard } from '../components/PosterCard';
import { fetchCatalog } from '../lib/addon-client';
import { enabledAddons } from '../lib/addon-store';
import { searchDemo } from '../lib/demo';
import { metaPath, navigate } from '../lib/nav';
import type { CatalogMetaPreview } from '../lib/types';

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

function saveRecent(query: string): string[] {
  const q = query.trim();
  if (!q) return loadRecents();
  const next = [q, ...loadRecents().filter((r) => r.toLowerCase() !== q.toLowerCase())].slice(0, 10);
  writeRecents(next);
  return next;
}

function removeRecent(query: string): string[] {
  const next = loadRecents().filter((r) => r.toLowerCase() !== query.toLowerCase());
  writeRecents(next);
  return next;
}

async function searchAllAddons(query: string): Promise<CatalogMetaPreview[]> {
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
        fetchCatalog(addon.manifestUrl, catalog.type, catalog.id, { search: query }),
      );
    }
  }
  const results = await Promise.allSettled(tasks);
  const out: CatalogMetaPreview[] = [];
  for (const r of results) {
    if (r.status === 'fulfilled') out.push(...r.value);
  }
  return out;
}

export default function SearchScreen({ initialQuery = '' }: { initialQuery?: string }) {
  const [input, setInput] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery.trim());
  const [filter, setFilter] = useState<Filter>('all');
  const [results, setResults] = useState<CatalogMetaPreview[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [recents, setRecents] = useState<string[]>(() => loadRecents());
  const generation = useRef(0);

  // Debounced search-as-you-type (300ms), stale responses ignored.
  useEffect(() => {
    const trimmed = input.trim();
    const timer = window.setTimeout(() => setQuery(trimmed), 300);
    return () => window.clearTimeout(timer);
  }, [input]);

  useEffect(() => {
    if (!query) {
      setResults([]);
      setSearched(false);
      setLoading(false);
      return;
    }
    const gen = ++generation.current;
    setLoading(true);
    setSearched(true);
    void (async () => {
      const [demo, addon] = await Promise.all([
        Promise.resolve(searchDemo(query)),
        searchAllAddons(query).catch(() => [] as CatalogMetaPreview[]),
      ]);
      if (generation.current !== gen) return;
      const seen = new Set<string>();
      const merged: CatalogMetaPreview[] = [];
      for (const meta of [...addon, ...demo]) {
        const key = `${meta.type}|${meta.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(meta);
      }
      setResults(merged);
      setLoading(false);
    })();
  }, [query]);

  const submit = () => {
    const q = input.trim();
    if (!q) return;
    setRecents(saveRecent(q));
    setQuery(q);
    (document.activeElement as HTMLElement | null)?.blur?.();
  };

  const applyQuickQuery = (q: string) => {
    setInput(q);
    setQuery(q);
    setRecents(saveRecent(q));
  };

  const visible =
    filter === 'all' ? results : results.filter((r) => r.type === filter);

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
                  onClick={() => {
                    writeRecents([]);
                    setRecents([]);
                  }}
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
                      onClick={() => setRecents(removeRecent(recent))}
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
              onClick={() => setFilter(value)}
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

      {loading && (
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

      {!loading && visible.length > 0 && (
        <div className="mt-5 grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
          {visible.map((meta) => (
            <PosterCard
              key={`${meta.type}|${meta.id}`}
              id={meta.id}
              layout="grid"
              title={meta.name}
              year={meta.releaseInfo ?? meta.year}
              posterUrl={
                meta.poster ??
                `https://picsum.photos/seed/${encodeURIComponent(meta.id)}/500/750`
              }
              rating={meta.imdbRating ?? meta.rating}
              onSelect={() => {
                setRecents(saveRecent(query));
                navigate(metaPath(meta.type, meta.id));
              }}
            />
          ))}
        </div>
      )}
    </main>
  );
}
