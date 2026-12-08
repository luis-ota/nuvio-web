import { useCallback, useEffect, useMemo, useState } from 'react';
import { Puzzle, X } from 'lucide-react';
import { CatalogRail } from '../components/CatalogRail';
import { HeroSpotlight, type HeroSpotlightItem } from '../components/HeroSpotlight';
import { LandscapeCard } from '../components/LandscapeCard';
import { PosterCard } from '../components/PosterCard';
import { fetchCatalog } from '../lib/addon-client';
import { enabledAddons, useAddons } from '../lib/addon-store';
import {
  DEMO_CATALOGS,
  getDemoHeroMetas,
  getDemoMeta,
  getDemoMetas,
  isDemoId,
} from '../lib/demo';
import {
  getContinueWatching,
  removeProgress,
  useLibrary,
} from '../lib/library-store';
import { metaPath, navigate, playStream } from '../lib/nav';
import { aggregateStreams, metaIdFromVideoId } from '../lib/streams';
import type { CatalogMetaPreview, HomeRail } from '../lib/types';

function posterFallback(id: string): string {
  return `https://picsum.photos/seed/${encodeURIComponent(id)}/500/750`;
}

function formatRemaining(position: number, duration: number): string | undefined {
  if (duration <= 0) return undefined;
  const mins = Math.max(1, Math.round((duration - position) / 60));
  return `${mins}m left`;
}

async function loadAddonRails(signal: AbortSignal): Promise<HomeRail[]> {
  const addons = enabledAddons();
  const tasks: Array<{
    addonName: string;
    manifestUrl: string;
    type: string;
    catalogId: string;
    title: string;
  }> = [];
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
    while (cursor < tasks.length && !signal.aborted) {
      const index = cursor++;
      const task = tasks[index];
      const key = `${task.manifestUrl}|${task.type}|${task.catalogId}`;
      try {
        const metas = await fetchCatalog(
          task.manifestUrl,
          task.type,
          task.catalogId,
          undefined,
          signal,
        );
        rails[index] = { ...task, key, metas };
      } catch (err) {
        if (signal.aborted) return;
        rails[index] = {
          ...task,
          key,
          metas: [],
          error:
            err instanceof Error ? err.message : 'Could not load this catalog.',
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
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const hasAddons = addons.some((a) => a.enabled);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    async function run() {
      setLoading(true);
      if (!enabledAddons().some((a) => a.enabled)) {
        if (!active) return;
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
        setLoading(false);
        return;
      }

      const loaded = await loadAddonRails(controller.signal);
      if (!active || controller.signal.aborted) return;
      setRails(loaded);
      setLoading(false);
    }

    void run();
    return () => {
      active = false;
      controller.abort();
    };
  }, [addons]);

  const continueWatching = useMemo(
    () => getContinueWatching(library),
    [library],
  );

  const { heroItems, heroTypeById } = useMemo(() => {
    const typeMap = new Map<string, string>();
    if (!hasAddons) {
      const items = getDemoHeroMetas().map((m) => {
        typeMap.set(m.id, m.type);
        return {
          id: m.id,
          title: m.name,
          backdropUrl: m.background ?? m.poster ?? posterFallback(m.id),
          year: m.releaseInfo ?? m.year,
          rating: m.imdbRating ?? m.rating,
          duration: m.runtime,
          genres: m.genres,
          overview: m.description,
        };
      });
      return { heroItems: items, heroTypeById: typeMap };
    }
    const first = (rails ?? []).find((r) => r.metas.length > 0);
    if (!first) return { heroItems: [] as HeroSpotlightItem[], heroTypeById: typeMap };
    const items = first.metas.slice(0, 5).map((m: CatalogMetaPreview) => {
      typeMap.set(m.id, m.type || first.type);
      return {
        id: m.id,
        title: m.name,
        backdropUrl: m.background ?? m.poster ?? posterFallback(m.id),
        year: m.releaseInfo ?? m.year,
        rating: m.imdbRating ?? m.rating,
        genres: m.genres,
        overview: m.description,
      };
    });
    return { heroItems: items, heroTypeById: typeMap };
  }, [hasAddons, rails]);

  const resolveHeroType = useCallback(
    (itemId: string): string => {
      const fromMap = heroTypeById.get(itemId);
      if (fromMap) return fromMap;
      if (isDemoId(itemId)) {
        return getDemoMeta(itemId)?.type ?? 'movie';
      }
      const rail = (rails ?? []).find((r) => r.metas.some((m) => m.id === itemId));
      return rail?.metas.find((m) => m.id === itemId)?.type ?? rail?.type ?? 'movie';
    },
    [heroTypeById, rails],
  );

  const openHero = useCallback(
    (item: HeroSpotlightItem) => {
      const type = resolveHeroType(item.id);
      navigate(metaPath(type, item.id));
    },
    [resolveHeroType],
  );

  const playHero = useCallback(
    async (item: HeroSpotlightItem) => {
      const type = resolveHeroType(item.id);
      if (type === 'series') {
        navigate(metaPath(type, item.id));
        return;
      }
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
      navigate(metaPath(type, item.id));
    },
    [resolveHeroType],
  );

  return (
    <main className="pb-8">
      {heroItems.length > 0 && (
        <HeroSpotlight
          items={heroItems}
          onPlay={(i) => void playHero(i)}
          onMoreInfo={openHero}
        />
      )}

      {!hasAddons && !bannerDismissed && (
        <div className="px-4 pt-4 sm:px-6">
          <div className="flex items-center gap-3 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)]/85 px-3.5 py-2.5 backdrop-blur-md">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-[var(--color-accent)]">
              <Puzzle className="h-4 w-4" aria-hidden="true" />
            </span>
            <p className="min-w-0 flex-1 text-xs leading-snug text-[var(--color-dim)] sm:text-sm">
              Showing built-in sample catalog. Add your own Stremio addons anytime.
            </p>
            <button
              type="button"
              onClick={() => navigate('/settings')}
              className="inline-flex min-h-[36px] shrink-0 items-center rounded-full bg-[var(--color-accent)] px-3.5 text-xs font-semibold text-[var(--color-accent-ink)] transition hover:opacity-90 active:scale-[0.97]"
            >
              Install addon
            </button>
            <button
              type="button"
              aria-label="Dismiss addon notice"
              onClick={() => setBannerDismissed(true)}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--color-dim)] transition hover:bg-white/10 hover:text-[var(--color-text)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {continueWatching.length > 0 && (
        <CatalogRail title="Continue Watching" className="mt-5">
          {continueWatching.map((entry) => {
            const metaId = entry.metaId ?? metaIdFromVideoId(entry.id);
            const fraction =
              entry.duration > 0 ? entry.position / entry.duration : 0;
            const episodeLabel =
              entry.season !== undefined && entry.episode !== undefined
                ? `S${entry.season} E${entry.episode}`
                : formatRemaining(entry.position, entry.duration);
            return (
              <LandscapeCard
                key={entry.id}
                id={entry.id}
                title={entry.title ?? entry.id}
                subtitle={episodeLabel}
                imageUrl={entry.poster ?? posterFallback(metaId)}
                progress={fraction}
                className="w-[240px] sm:w-[272px]"
                onSelect={() =>
                  navigate(metaPath(entry.type ?? 'movie', metaId))
                }
                onRemove={() => removeProgress(entry.id)}
              />
            );
          })}
        </CatalogRail>
      )}

      {loading && !rails && (
        <div className="px-4 pt-8 sm:px-6" aria-label="Loading catalogs">
          {[0, 1, 2].map((i) => (
            <div key={i} className="mb-6">
              <div className="mb-3 h-5 w-40 animate-pulse rounded bg-[var(--color-surface-2)]" />
              <div className="flex gap-3 overflow-hidden">
                {[0, 1, 2, 3].map((j) => (
                  <div key={j} className="w-[128px] shrink-0 sm:w-[148px]">
                    <div className="aspect-[2/3] animate-pulse rounded-[12px] bg-[var(--color-surface-2)]" />
                    <div className="mt-2 h-4 w-3/4 animate-pulse rounded bg-[var(--color-surface-2)]" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {(rails ?? []).map((rail) => (
        <section key={rail.key} className="mt-4">
          <CatalogRail
            title={rail.title}
            subtitle={rail.addonName === 'DEMO' ? 'Sample' : rail.addonName}
            onViewAll={
              rail.addonName === 'DEMO'
                ? () => navigate(`/discover?cat=${encodeURIComponent(`demo|${rail.catalogId}`)}`)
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
                layout="rail"
                onSelect={() =>
                  navigate(metaPath(meta.type || rail.type, meta.id))
                }
              />
            ))}
          </CatalogRail>
          {rail.error && (
            <p className="px-4 text-sm text-[var(--color-dim)] sm:px-6">
              {rail.addonName} couldn't load right now. {rail.error}
            </p>
          )}
          {!rail.error && rail.metas.length === 0 && !loading && (
            <p className="px-4 text-sm text-[var(--color-dim)] sm:px-6">
              Nothing here yet from {rail.addonName}.
            </p>
          )}
        </section>
      ))}

      {!loading && rails && rails.length === 0 && hasAddons && (
        <p className="px-4 pt-8 text-sm text-[var(--color-dim)] sm:px-6">
          Your addons don't offer any catalogs yet. Open Addons in Settings to
          check their status, or remove an addon that isn't responding.
        </p>
      )}
    </main>
  );
}
