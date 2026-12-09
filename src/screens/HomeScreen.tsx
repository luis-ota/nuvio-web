import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Puzzle, X } from 'lucide-react';
import { CatalogRail } from '../components/CatalogRail';
import { HeroSpotlight, type HeroSpotlightItem } from '../components/HeroSpotlight';
import { LandscapeCard } from '../components/LandscapeCard';
import { PosterCard } from '../components/PosterCard';
import { ADDON_TIMEOUT_MS, fetchCatalog } from '../lib/addon-client';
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
import type { CatalogMetaPreview, HomeRail, InstalledAddon } from '../lib/types';

/** Catalogs per addon shown on Home (unchanged cap, full lists live in Discover). */
const CATALOGS_PER_ADDON = 6;
/** Concurrent catalog fetches. Bounded so mobile radios/sockets stay sane. */
const RAIL_FETCH_CONCURRENCY = 4;
/** Posters mounted per rail. The rail scrolls horizontally and "View all"
 *  opens the full catalog in Discover, so mounting every meta (often 100+)
 *  per rail is wasted DOM on first paint. */
const POSTERS_PER_RAIL_LIMIT = 24;
/** Continue Watching cards mounted; the rest stays in the library store. */
const CONTINUE_WATCHING_LIMIT = 24;
/** How long a completed board is reused verbatim on remount (back-navigation
 *  from Detail is the common case). Older than this, the cached board paints
 *  instantly and revalidates in the background instead of showing a skeleton. */
const RAILS_CACHE_TTL_MS = 60_000;
/** Pre-mount deferred rails this far outside the viewport so they are ready
 *  before they scroll into view. */
const DEFERRED_RAIL_ROOT_MARGIN = '640px 0px 640px 0px';

function posterFallback(id: string): string {
  return `https://picsum.photos/seed/${encodeURIComponent(id)}/500/750`;
}

function formatRemaining(position: number, duration: number): string | undefined {
  if (duration <= 0) return undefined;
  const mins = Math.max(1, Math.round((duration - position) / 60));
  return `${mins}m left`;
}

/** Stable identity for the enabled catalog task set. The fetch effect keys
 *  off this string instead of the addons array, so unrelated addon-list
 *  changes (installing a disabled addon, a manifest refresh that keeps the
 *  same catalogs) no longer trigger a full board refetch. */
function addonsSignatureOf(addons: InstalledAddon[]): string {
  return addons
    .filter((a) => a.enabled)
    .map((a) =>
      JSON.stringify([
        a.manifestUrl,
        (a.manifest.catalogs ?? []).slice(0, CATALOGS_PER_ADDON).map((c) => [
          c.type,
          c.id,
          c.name ?? '',
        ]),
      ]),
    )
    .join('\n');
}

/**
 * One catalog fetch with a hard total budget of ADDON_TIMEOUT_MS (8s).
 * fetchCatalog's own 8s timeout applies per attempt, and fetchJson retries
 * through each configured proxy template, so without this cap a hanging
 * addon could occupy a worker slot for 8s x (1 + proxies). Aborting the
 * caller's signal here stops the whole attempt chain at 8s and frees the
 * slot for queued catalogs. A caller abort (unmount) still wins silently.
 */
async function fetchCatalogWithinBudget(
  manifestUrl: string,
  type: string,
  catalogId: string,
  signal: AbortSignal,
): Promise<CatalogMetaPreview[]> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ADDON_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await fetchCatalog(manifestUrl, type, catalogId, undefined, controller.signal);
  } catch (err) {
    if (timedOut && !signal.aborted) {
      throw new Error('This catalog took too long to respond.');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Loads every enabled catalog with a small worker pool and reports each rail
 * the moment it settles via onRail(index, rail). The board therefore paints
 * progressively: the hero and the first rails appear as soon as the fastest
 * catalogs land, instead of waiting for the slowest addon (previously every
 * rail waited on an up-to-8s straggler, behind a full-board skeleton).
 * Rails are returned in task order; unsettled slots stay sparse until they
 * arrive. Errors become per-rail error entries, never a board failure.
 */
async function loadAddonRails(
  signal: AbortSignal,
  onRail: (index: number, rail: HomeRail) => void,
): Promise<Array<HomeRail | undefined>> {
  const addons = enabledAddons();
  const tasks: Array<{
    addonName: string;
    manifestUrl: string;
    type: string;
    catalogId: string;
    title: string;
  }> = [];
  for (const addon of addons) {
    const catalogs = (addon.manifest.catalogs ?? []).slice(0, CATALOGS_PER_ADDON);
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

  const rails: Array<HomeRail | undefined> = new Array(tasks.length);
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < tasks.length && !signal.aborted) {
      const index = cursor++;
      const task = tasks[index];
      const key = `${task.manifestUrl}|${task.type}|${task.catalogId}`;
      try {
        const metas = await fetchCatalogWithinBudget(
          task.manifestUrl,
          task.type,
          task.catalogId,
          signal,
        );
        rails[index] = { ...task, key, metas };
        onRail(index, rails[index] as HomeRail);
      } catch (err) {
        if (signal.aborted) return;
        rails[index] = {
          ...task,
          key,
          metas: [],
          error:
            err instanceof Error ? err.message : 'Could not load this catalog.',
        };
        onRail(index, rails[index] as HomeRail);
      }
    }
  }
  const workerCount = Math.min(RAIL_FETCH_CONCURRENCY, tasks.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return rails;
}

/* Last completed board, kept at module scope so it survives unmount/remount
 * (App unmounts HomeScreen on every navigation). Keyed by the enabled-addons
 * signature: any real catalog-set change invalidates it implicitly. */
let railsCache: {
  signature: string;
  rails: Array<HomeRail | undefined>;
  updatedAt: number;
} | null = null;

/**
 * Defers mounting a rail's cards until the rail is near the viewport.
 * Mounting every PosterCard of every rail up front (36 rails x up to 100
 * metas) dominates first-paint time on mobile even though the images are
 * lazy. The placeholder reserves roughly one rail of height so document
 * geometry stays stable, and the 640px root margin pre-mounts rails just
 * before they scroll in. Falls back to immediate rendering where
 * IntersectionObserver is unavailable.
 */
function DeferredRail({ children }: { children: ReactNode }) {
  const placeholderRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(
    () => typeof IntersectionObserver === 'undefined',
  );

  useEffect(() => {
    if (visible) return;
    const el = placeholderRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: DEFERRED_RAIL_ROOT_MARGIN, threshold: 0 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible]);

  if (visible) return <>{children}</>;
  return (
    <div
      ref={placeholderRef}
      aria-hidden="true"
      className="min-h-[300px] sm:min-h-[332px]"
    />
  );
}

interface RailSectionProps {
  rail: HomeRail;
  loading: boolean;
  onOpenItem: (type: string, id: string) => void;
  onViewAll: (rail: HomeRail) => void;
}

/** One catalog rail. Memoized with stable callbacks from the parent so a
 *  newly arrived rail (or the loading flag flipping) does not re-render
 *  every already-painted rail card on the board. */
const RailSection = memo(function RailSection({
  rail,
  loading,
  onOpenItem,
  onViewAll,
}: RailSectionProps) {
  const railContent = (
    <CatalogRail
      title={rail.title}
      subtitle={rail.addonName === 'DEMO' ? 'Sample' : rail.addonName}
      onViewAll={() => onViewAll(rail)}
    >
      {rail.metas.slice(0, POSTERS_PER_RAIL_LIMIT).map((meta) => (
        <PosterCard
          key={`${rail.key}|${meta.id}`}
          id={meta.id}
          title={meta.name}
          year={meta.releaseInfo ?? meta.year}
          posterUrl={meta.poster ?? posterFallback(meta.id)}
          rating={meta.imdbRating ?? meta.rating}
          layout="rail"
          onSelect={() => onOpenItem(meta.type || rail.type, meta.id)}
        />
      ))}
    </CatalogRail>
  );

  return (
    <section className="mt-4">
      {rail.metas.length > 0 ? (
        <DeferredRail>{railContent}</DeferredRail>
      ) : (
        railContent
      )}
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
  );
});

interface ContinueWatchingRow {
  entryId: string;
  metaId: string;
  type: string;
  title: string;
  subtitle?: string;
  imageUrl: string;
  fraction: number;
}

interface ContinueWatchingRailProps {
  rows: ContinueWatchingRow[];
  onOpen: (row: ContinueWatchingRow) => void;
  onRemove: (entryId: string) => void;
}

/** Continue Watching rail. Memoized so board-level state updates (rails
 *  arriving, banner dismissed) do not re-render these cards; it only
 *  updates when the progress-derived rows actually change. */
const ContinueWatchingRail = memo(function ContinueWatchingRail({
  rows,
  onOpen,
  onRemove,
}: ContinueWatchingRailProps) {
  return (
    <CatalogRail title="Continue Watching" className="mt-5">
      {rows.map((row) => (
        <LandscapeCard
          key={row.entryId}
          id={row.entryId}
          title={row.title}
          subtitle={row.subtitle}
          imageUrl={row.imageUrl}
          progress={row.fraction}
          className="w-[240px] sm:w-[272px]"
          onSelect={() => onOpen(row)}
          onRemove={() => onRemove(row.entryId)}
        />
      ))}
    </CatalogRail>
  );
});

export default function HomeScreen() {
  const addons = useAddons();
  const library = useLibrary();
  const [rails, setRails] = useState<Array<HomeRail | undefined> | null>(null);
  const [loading, setLoading] = useState(true);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  /* The rail the hero is pinned to. With progressive loading, rails settle
   * out of order; without pinning, the hero would silently swap to an
   * earlier-task rail (and restart its image) whenever a slower catalog
   * landed after a faster one. Reset whenever the catalog task set changes. */
  const [heroRailKey, setHeroRailKey] = useState<string | null>(null);
  const hasAddons = addons.some((a) => a.enabled);
  const addonsSignature = useMemo(() => addonsSignatureOf(addons), [addons]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setHeroRailKey(null);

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
      setLoading(false);
      return () => {
        active = false;
        controller.abort();
      };
    }

    const cached =
      railsCache && railsCache.signature === addonsSignature ? railsCache : null;

    // Fresh cache (typical back-navigation within a minute): repaint the
    // previous board instantly with zero network requests.
    if (cached && Date.now() - cached.updatedAt < RAILS_CACHE_TTL_MS) {
      setRails(cached.rails);
      setLoading(false);
      return () => {
        active = false;
        controller.abort();
      };
    }

    // Stale cache: paint it instantly and revalidate in the background.
    // A failed revalidation never blanks a rail that previously had content.
    let merged: Array<HomeRail | undefined> = cached ? [...cached.rails] : [];
    let hadFreshSuccess = false;
    if (cached) {
      setRails(merged);
      setLoading(false);
    } else {
      setLoading(true);
    }

    async function run() {
      await loadAddonRails(controller.signal, (index, rail) => {
        if (!active || controller.signal.aborted) return;
        if (!rail.error) hadFreshSuccess = true;
        const existing = merged[index];
        const nextRail =
          rail.error && existing && existing.metas.length > 0 ? existing : rail;
        merged = [...merged];
        merged[index] = nextRail;
        setRails(merged);
      });
      if (!active || controller.signal.aborted) return;
      setRails(merged);
      setLoading(false);
      const hasContent = merged.some((r) => r && r.metas.length > 0);
      if (hasContent && (hadFreshSuccess || !cached)) {
        railsCache = {
          signature: addonsSignature,
          rails: merged,
          updatedAt: Date.now(),
        };
      }
    }

    void run();
    return () => {
      active = false;
      controller.abort();
    };
  }, [addonsSignature]);

  // Pin the hero to the first non-empty rail that arrives (see heroRailKey).
  useEffect(() => {
    if (heroRailKey || !rails) return;
    const first = rails.find((r): r is HomeRail => r !== undefined && r.metas.length > 0);
    if (first) setHeroRailKey(first.key);
  }, [rails, heroRailKey]);

  // Derived only from the progress slice: adding to My List or History
  // creates a new library state but keeps this memo (and the mounted
  // Continue Watching cards) untouched.
  const continueWatchingRows = useMemo<ContinueWatchingRow[]>(() => {
    return getContinueWatching(library)
      .slice(0, CONTINUE_WATCHING_LIMIT)
      .map((entry) => {
        const metaId = entry.metaId ?? metaIdFromVideoId(entry.id);
        return {
          entryId: entry.id,
          metaId,
          type: entry.type ?? 'movie',
          title: entry.title ?? entry.id,
          subtitle:
            entry.season !== undefined && entry.episode !== undefined
              ? `S${entry.season} E${entry.episode}`
              : formatRemaining(entry.position, entry.duration),
          imageUrl: entry.poster ?? posterFallback(metaId),
          fraction: entry.duration > 0 ? entry.position / entry.duration : 0,
        };
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library.progress]);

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
    const settled = (rails ?? []).filter((r): r is HomeRail => Boolean(r));
    const pinned = heroRailKey
      ? settled.find((r) => r.key === heroRailKey && r.metas.length > 0)
      : undefined;
    const first = pinned ?? settled.find((r) => r.metas.length > 0);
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
  }, [hasAddons, rails, heroRailKey]);

  const resolveHeroType = useCallback(
    (itemId: string): string => {
      const fromMap = heroTypeById.get(itemId);
      if (fromMap) return fromMap;
      if (isDemoId(itemId)) {
        return getDemoMeta(itemId)?.type ?? 'movie';
      }
      const rail = (rails ?? []).find((r) => r && r.metas.some((m) => m.id === itemId));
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

  const handlePlayHero = useCallback(
    (item: HeroSpotlightItem) => {
      void playHero(item);
    },
    [playHero],
  );

  const openRailItem = useCallback((type: string, id: string) => {
    navigate(metaPath(type, id));
  }, []);

  const openRailViewAll = useCallback((rail: HomeRail) => {
    if (rail.addonName === 'DEMO') {
      navigate(`/discover?cat=${encodeURIComponent(`demo|${rail.catalogId}`)}`);
    } else {
      navigate(
        `/discover?cat=${encodeURIComponent(`${rail.type}|${rail.catalogId}|${rail.addonName}`)}`,
      );
    }
  }, []);

  const openContinueWatchingRow = useCallback((row: ContinueWatchingRow) => {
    navigate(metaPath(row.type, row.metaId));
  }, []);

  const handleRemoveProgress = useCallback((entryId: string) => {
    removeProgress(entryId);
  }, []);

  const visibleRails = (rails ?? []).filter((r): r is HomeRail => Boolean(r));

  return (
    <main className="pb-8">
      {heroItems.length > 0 && (
        <HeroSpotlight
          items={heroItems}
          onPlay={handlePlayHero}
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

      {continueWatchingRows.length > 0 && (
        <ContinueWatchingRail
          rows={continueWatchingRows}
          onOpen={openContinueWatchingRow}
          onRemove={handleRemoveProgress}
        />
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

      {visibleRails.map((rail) => (
        <RailSection
          key={rail.key}
          rail={rail}
          loading={loading}
          onOpenItem={openRailItem}
          onViewAll={openRailViewAll}
        />
      ))}

      {!loading && rails && visibleRails.length === 0 && hasAddons && (
        <p className="px-4 pt-8 text-sm text-[var(--color-dim)] sm:px-6">
          Your addons don't offer any catalogs yet. Open Addons in Settings to
          check their status, or remove an addon that isn't responding.
        </p>
      )}
    </main>
  );
}
