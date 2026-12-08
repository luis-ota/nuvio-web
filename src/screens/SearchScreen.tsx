import { useEffect, useRef, useState } from 'react';
import { PosterCard } from '../components/PosterCard';
import { fetchCatalog } from '../lib/addon-client';
import { enabledAddons } from '../lib/addon-store';
import { searchDemo } from '../lib/demo';
import { metaPath, navigate } from '../lib/nav';
import type { CatalogMetaPreview } from '../lib/types';

const RECENTS_KEY = 'nuvio-web.v1.recents';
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

function saveRecent(query: string): void {
  const q = query.trim();
  if (!q) return;
  try {
    const next = [q, ...loadRecents().filter((r) => r.toLowerCase() !== q.toLowerCase())].slice(0, 10);
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    /* private browsing etc. — recents are best-effort */
  }
}

async function searchAllAddons(query: string): Promise<CatalogMetaPreview[]> {
  const addons = enabledAddons().slice(0, 8);
  const tasks: Promise<CatalogMetaPreview[]>[] = [];
  for (const addon of addons) {
    const catalogs = addon.manifest.catalogs ?? [];
    // Prefer catalogs that declare a search extra; fall back to the first catalog.
    const withSearch = catalogs.filter((c) =>
      (c.extra ?? []).some((e) => e.name === 'search'),
    );
    const targets = (withSearch.length ? withSearch : catalogs.slice(0, 1));
    for (const catalog of targets) {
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
    saveRecent(q);
    setRecents(loadRecents());
    setQuery(q);
    (document.activeElement as HTMLElement | null)?.blur?.();
  };

  const visible =
    filter === 'all' ? results : results.filter((r) => r.type === filter);

  return (
    <main className="px-4 pb-10 pt-4">
      <h1 className="text-2xl font-bold">Search</h1>

      <form
        className="mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex items-center gap-2">
          <label className="relative flex-1">
            <span className="sr-only">Search movies and series</span>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              type="search"
              enterKeyHint="search"
              placeholder="Movies, series, genres…"
              className="min-h-[48px] w-full rounded-full bg-zinc-900 px-5 text-base text-white ring-1 ring-white/10 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-white"
            />
            {input && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setInput('');
                  setQuery('');
                }}
                className="absolute right-1 top-1/2 inline-flex h-[44px] w-[44px] -translate-y-1/2 items-center justify-center rounded-full text-lg text-zinc-300"
              >
                ×
              </button>
            )}
          </label>
          <button
            type="submit"
            className="inline-flex min-h-[48px] items-center rounded-full bg-white px-5 text-sm font-semibold text-black active:scale-[0.98]"
          >
            Search
          </button>
        </div>
      </form>

      {recents.length > 0 && !query && (
        <div className="mt-4">
          <p className="text-sm font-medium text-zinc-400">Recent searches</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {recents.map((recent) => (
              <button
                key={recent}
                type="button"
                onClick={() => {
                  setInput(recent);
                  setQuery(recent);
                }}
                className="inline-flex min-h-[40px] items-center rounded-full bg-zinc-900 px-4 text-sm text-zinc-100 ring-1 ring-white/10"
              >
                {recent}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="mt-5 flex gap-2" role="tablist" aria-label="Filter by type">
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
            className={`inline-flex min-h-[40px] items-center rounded-full px-4 text-sm font-medium ring-1 ${
              filter === value
                ? 'bg-white text-black ring-white'
                : 'bg-zinc-900 text-zinc-200 ring-white/10'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading && (
        <div className="mt-6 flex flex-wrap gap-3" aria-label="Searching">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="w-[128px]">
              <div className="aspect-[2/3] animate-pulse rounded-xl bg-zinc-800" />
              <div className="mt-2 h-4 w-3/4 animate-pulse rounded bg-zinc-800" />
            </div>
          ))}
        </div>
      )}

      {!loading && searched && visible.length === 0 && (
        <div className="mt-10 text-center">
          <p className="font-medium">No results for “{query}”</p>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-snug text-zinc-400">
            Try a different title or genre — or check that an addon with a
            search catalog is installed in Settings.
          </p>
        </div>
      )}

      {!loading && !searched && (
        <p className="mt-8 text-sm leading-snug text-zinc-400">
          Type a title above. Results come from your installed addons (and the
          built-in demo catalog).
        </p>
      )}

      <div className="mt-5 flex flex-wrap gap-3">
        {visible.map((meta) => (
          <PosterCard
            key={`${meta.type}|${meta.id}`}
            id={meta.id}
            title={meta.name}
            year={meta.releaseInfo ?? meta.year}
            posterUrl={meta.poster ?? `https://picsum.photos/seed/${encodeURIComponent(meta.id)}/500/750`}
            rating={meta.imdbRating ?? meta.rating}
            onSelect={() => {
              saveRecent(query);
              navigate(metaPath(meta.type, meta.id));
            }}
          />
        ))}
      </div>
    </main>
  );
}
