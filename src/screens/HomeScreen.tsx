import { useCallback, useEffect, useMemo, useState } from 'react';
import { CatalogRail } from '../components/CatalogRail';
import { HeroSpotlight, type HeroSpotlightItem } from '../components/HeroSpotlight';
import { PosterCard } from '../components/PosterCard';
import { fetchCatalog } from '../lib/addon-client';
import { enabledAddons, useAddons } from '../lib/addon-store';
import {
  DEMO_CATALOGS,
  getDemoHeroMetas,
  getDemoMetas,
  isDemoId,
} from '../lib/demo';
import { getContinueWatching, useLibrary } from '../lib/library-store';
import { metaPath, navigate, playStream } from '../lib/nav';
import { aggregateStreams, metaIdFromVideoId } from '../lib/streams';
import type { CatalogMetaPreview, HomeRail } from '../lib/types';

function posterFallback(id: string): string {
  return `https://picsum.photos/seed/${encodeURIComponent(id)}/500/750`;
}

async function loadAddonRails(): Promise<HomeRail[]> {
  const addons = enabledAddons();
  const tasks: Array<{ addonName: string; manifestUrl: string; type: string; catalogId: string; title: string }> = [];
  for (const addon of addons) {
    const catalogs = (addon.manifest.catalogs ?? []).slice(0, 6);
    for (const catalog of catalogs) {
      tasks.push({
        addonName: addon.manifest.name,
        manifestUrl: addon.manifestUrl,
        type: catalog.type,
        catalogId: catalog.id,
        title: catalog.name ?? catalog.id,
      });
    }
  }

  const rails: HomeRail[] = new Array(tasks.length);
  // Concurrency-capped at 4 so one slow addon never blocks the board.
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < tasks.length) {
      const index = cursor++;
      const task = tasks[index];
      const key = `${task.manifestUrl}|${task.type}|${task.catalogId}`;
      try {
        const metas = await fetchCatalog(task.manifestUrl, task.type, task.catalogId);
        rails[index] = { ...task, key, metas };
      } catch (err) {
        rails[index] = {
          ...task,
          key,
          metas: [],
          error: err instanceof Error ? err.message : 'Could not load this catalog.',
        };
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  return rails.filter(Boolean);
}

export default function HomeScreen() {
  const addons = useAddons();
  const library = useLibrary();
  const [rails, setRails] = useState<HomeRail[] | null>(null);
  const [loading, setLoading] = useState(true);
  const hasAddons = addons.some((a) => a.enabled);

  const reload = useCallback(async () => {
    setLoading(true);
    if (!enabledAddons().some((a) => a.enabled)) {
      setRails(
        DEMO_CATALOGS.map((c) => ({
          key: `demo|${c.type}|${c.id}`,
          title: c.name,
          addonName: 'DEMO',
          type: c.type,
          catalogId: c.id,
          metas: getDemoMetas(c.id),
        })),
      );
    } else {
      setRails(await loadAddonRails());
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, addons]);

  const continueWatching = useMemo(
    () => getContinueWatching(library),
    [library],
  );

  const heroItems: HeroSpotlightItem[] = useMemo(() => {
    if (!hasAddons) {
      return getDemoHeroMetas().map((m) => ({
        id: m.id,
        title: m.name,
        backdropUrl: m.background ?? m.poster ?? posterFallback(m.id),
        year: m.releaseInfo ?? m.year,
        rating: m.imdbRating ?? m.rating,
        duration: m.runtime,
        genres: m.genres,
        overview: m.description,
      }));
    }
    const first = (rails ?? []).find((r) => r.metas.length > 0);
    if (!first) return [];
    return first.metas.slice(0, 5).map((m: CatalogMetaPreview) => ({
      id: m.id,
      title: m.name,
      backdropUrl: m.background ?? m.poster ?? posterFallback(m.id),
      year: m.releaseInfo ?? m.year,
      rating: m.imdbRating ?? m.rating,
      genres: m.genres,
      overview: m.description,
    }));
  }, [hasAddons, rails]);

  const openHero = useCallback((item: HeroSpotlightItem) => {
    const rail = (rails ?? []).find((r) => r.metas.some((m) => m.id === item.id));
    const type = rail?.type ?? (isDemoId(item.id) ? 'movie' : 'movie');
    navigate(metaPath(type, item.id));
  }, [rails]);

  const playHero = useCallback(
    async (item: HeroSpotlightItem) => {
      const rail = (rails ?? []).find((r) => r.metas.some((m) => m.id === item.id));
      const type = rail?.type ?? 'movie';
      try {
        const { streams } = await aggregateStreams(type, item.id);
        const first = streams.find((s) => s.playable && s.url);
        if (first?.url) {
          playStream({
            url: first.url,
            title: item.title,
            videoId: item.id,
            metaId: item.id,
            metaType: type,
            poster: item.backdropUrl,
            addonManifestUrl: first.addonManifestUrl,
          });
          return;
        }
      } catch {
        /* fall through to the detail page */
      }
      // Series need an episode picked — go to detail.
      navigate(metaPath(type, item.id));
    },
    [rails],
  );

  return (
    <main className="pb-8">
      {heroItems.length > 0 && (
        <HeroSpotlight items={heroItems} onPlay={(i) => void playHero(i)} onMoreInfo={openHero} />
      )}

      {!hasAddons && (
        <div className="px-4 pt-5">
          <div className="rounded-2xl border border-white/10 bg-zinc-900 p-4">
            <p className="text-base font-semibold">No addons installed yet</p>
            <p className="mt-1 text-sm leading-snug text-zinc-400">
              Nuvio holds no content of its own — catalogs and streams come from
              the addons you install, just like Stremio. You're seeing a labeled
              demo with sample videos so you can try everything right now.
            </p>
            <button
              type="button"
              onClick={() => navigate('/settings')}
              className="mt-3 inline-flex min-h-[44px] items-center rounded-full bg-white px-5 text-sm font-semibold text-black active:scale-[0.98]"
            >
              Install an addon
            </button>
          </div>
        </div>
      )}

      {continueWatching.length > 0 && (
        <CatalogRail title="Continue Watching" className="mt-6">
          {continueWatching.map((entry) => {
            const metaId = metaIdFromVideoId(entry.id);
            const fraction = entry.duration > 0 ? entry.position / entry.duration : 0;
            return (
              <PosterCard
                key={entry.id}
                id={entry.id}
                title={entry.title ?? entry.id}
                posterUrl={entry.poster ?? posterFallback(entry.id)}
                progress={fraction}
                onSelect={() => navigate(metaPath(entry.type ?? 'movie', metaId))}
              />
            );
          })}
        </CatalogRail>
      )}

      {loading && !rails && (
        <div className="px-4 pt-8" aria-label="Loading catalogs">
          {[0, 1, 2].map((i) => (
            <div key={i} className="mb-6">
              <div className="mb-3 h-5 w-40 animate-pulse rounded bg-zinc-800" />
              <div className="flex gap-3 overflow-hidden">
                {[0, 1, 2, 3].map((j) => (
                  <div key={j} className="w-[128px] shrink-0">
                    <div className="aspect-[2/3] animate-pulse rounded-xl bg-zinc-800" />
                    <div className="mt-2 h-4 w-3/4 animate-pulse rounded bg-zinc-800" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {(rails ?? []).map((rail) => (
        <section key={rail.key} className="mt-6">
          <CatalogRail
            title={rail.title}
            subtitle={rail.addonName !== 'DEMO' ? rail.addonName : undefined}
            onViewAll={
              rail.addonName === 'DEMO'
                ? undefined
                : () =>
                    navigate(
                      `/discover?cat=${encodeURIComponent(`${rail.type}|${rail.catalogId}|${rail.addonName}`)}`,
                    )
            }
          >
            {rail.metas.map((meta) => (
              <PosterCard
                key={`${rail.key}|${meta.id}`}
                id={meta.id}
                title={meta.name}
                year={meta.releaseInfo ?? meta.year}
                posterUrl={meta.poster ?? posterFallback(meta.id)}
                rating={meta.imdbRating ?? meta.rating}
                onSelect={() => navigate(metaPath(meta.type || rail.type, meta.id))}
              />
            ))}
          </CatalogRail>
          {rail.error && (
            <p className="px-4 text-sm text-zinc-500">
              {rail.addonName} couldn't load right now. {rail.error}
            </p>
          )}
          {!rail.error && rail.metas.length === 0 && !loading && (
            <p className="px-4 text-sm text-zinc-500">Nothing here yet from {rail.addonName}.</p>
          )}
        </section>
      ))}

      {!loading && rails && rails.length === 0 && hasAddons && (
        <p className="px-4 pt-8 text-sm text-zinc-400">
          Your addons don't offer any catalogs yet. Open Settings → Addons to
          check their status, or remove an addon that isn't responding.
        </p>
      )}
    </main>
  );
}
