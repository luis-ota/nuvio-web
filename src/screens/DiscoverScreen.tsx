import { useCallback, useEffect, useMemo, useState } from 'react';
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
}

export default function DiscoverScreen({ catKey }: { catKey?: string }) {
  const addons = useAddons();
  const [items, setItems] = useState<CatalogMetaPreview[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const options = useMemo<CatalogOption[]>(() => {
    const out: CatalogOption[] = [];
    for (const c of DEMO_CATALOGS) {
      out.push({
        key: `demo|${c.id}`,
        label: c.name,
        source: 'DEMO',
        type: c.type,
        catalogId: c.id,
        isDemo: true,
      });
    }
    addons
      .filter((a) => a.enabled)
      .forEach((addon, ai) => {
        (addon.manifest.catalogs ?? []).forEach((catalog, ci) => {
          out.push({
            key: `addon|${ai}|${ci}`,
            label: catalog.name ?? catalog.id,
            source: addon.manifest.name,
            addonManifestUrl: addon.manifestUrl,
            type: catalog.type,
            catalogId: catalog.id,
            isDemo: false,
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

  const load = useCallback(
    async (option: CatalogOption, skip: number) => {
      if (option.isDemo) {
        const metas = getDemoMetas(option.catalogId);
        setItems(skip === 0 ? metas : metas.slice(skip));
        setHasMore(false);
        return;
      }
      const metas = await fetchCatalog(
        option.addonManifestUrl ?? '',
        option.type,
        option.catalogId,
        skip > 0 ? { skip: String(skip) } : undefined,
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
    load(selected, 0)
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'Could not load this catalog. Pull back and try again.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected, load]);

  const loadMore = async () => {
    if (!selected || loadingMore) return;
    setLoadingMore(true);
    try {
      await load(selected, items.length);
    } catch {
      setHasMore(false);
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <main className="px-4 pb-10 pt-4">
      <h1 className="text-2xl font-bold">Discover</h1>

      <div className="no-scrollbar -mx-4 mt-4 flex gap-2 overflow-x-auto px-4 pb-1">
        {options.map((option) => {
          const active = option.key === selectedKey;
          return (
            <button
              key={option.key}
              type="button"
              aria-pressed={active}
              onClick={() =>
                navigate(
                  `/discover?cat=${encodeURIComponent(option.key)}`,
                )
              }
              className={`inline-flex min-h-[44px] shrink-0 items-center rounded-full px-4 text-sm font-medium ring-1 ${
                active
                  ? 'bg-white text-black ring-white'
                  : 'bg-zinc-900 text-zinc-200 ring-white/10 active:bg-zinc-800'
              }`}
            >
              {option.label}
              <span className={active ? 'ml-2 text-xs text-zinc-600' : 'ml-2 text-xs text-zinc-500'}>
                {option.source}
              </span>
            </button>
          );
        })}
      </div>

      {loading && (
        <div className="mt-6 flex flex-wrap gap-3" aria-label="Loading catalog">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="w-[128px]">
              <div className="aspect-[2/3] animate-pulse rounded-xl bg-zinc-800" />
              <div className="mt-2 h-4 w-3/4 animate-pulse rounded bg-zinc-800" />
            </div>
          ))}
        </div>
      )}

      {error && !loading && (
        <div className="mt-8 rounded-2xl border border-white/10 bg-zinc-900 p-4">
          <p className="font-medium">Couldn't load this catalog</p>
          <p className="mt-1 text-sm text-zinc-400">{error}</p>
          <button
            type="button"
            onClick={() => selected && void load(selected, 0)}
            className="mt-3 inline-flex min-h-[44px] items-center rounded-full bg-white px-5 text-sm font-semibold text-black"
          >
            Try again
          </button>
        </div>
      )}

      {!loading && !error && items.length === 0 && (
        <p className="mt-8 text-sm text-zinc-400">
          Nothing in this catalog yet. Try another one above.
        </p>
      )}

      <div className="mt-5 flex flex-wrap gap-3">
        {items.map((meta) => (
          <PosterCard
            key={`${selectedKey}|${meta.id}`}
            id={meta.id}
            title={meta.name}
            year={meta.releaseInfo ?? meta.year}
            posterUrl={meta.poster ?? `https://picsum.photos/seed/${encodeURIComponent(meta.id)}/500/750`}
            rating={meta.imdbRating ?? meta.rating}
            onSelect={() => navigate(metaPath(meta.type || selected?.type || 'movie', meta.id))}
          />
        ))}
      </div>

      {hasMore && !loading && (
        <button
          type="button"
          onClick={() => void loadMore()}
          disabled={loadingMore}
          className="mt-6 inline-flex min-h-[48px] w-full items-center justify-center rounded-full bg-zinc-800 text-sm font-medium text-white ring-1 ring-white/10 disabled:opacity-50"
        >
          {loadingMore ? 'Loading…' : 'Load more'}
        </button>
      )}
    </main>
  );
}
