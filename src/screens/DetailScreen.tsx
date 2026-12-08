import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronLeft,
  Copy,
  Cpu,
  ExternalLink,
  HardDrive,
  Info,
  Magnet,
  Play,
  Plus,
  RefreshCw,
  Server,
  Star,
  User,
  Users,
} from 'lucide-react';
import {
  addonSupportsResource,
  fetchMeta,
  subscribeStreamingServers,
} from '../lib/addon-client';
import { enabledAddons } from '../lib/addon-store';
import { getDemoMeta, isDemoId } from '../lib/demo';
import {
  getProgress,
  isInMyList,
  recordHistory,
  removeProgress,
  toggleList,
  useLibrary,
} from '../lib/library-store';
import { navigate, playStream, type NextEpisodeRef } from '../lib/nav';
import {
  aggregateStreams,
  type AggregateResult,
  type EnrichedStream,
} from '../lib/streams';
import {
  isUnkernelSupported,
  startUnkernelServer,
  useUnkernelState,
} from '../lib/unkernel-server';
import type { Meta, VideoEpisode } from '../lib/types';

type StreamFilter = 'all' | 'playable' | '4k' | '1080p' | '720p';
const PAGE_SIZE = 25;

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const m = Math.floor(seconds / 60);
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}h ${m % 60}m left` : `${m}m left`;
}

function pickInitialEpisode(videos: VideoEpisode[]): VideoEpisode {
  let latest: { video: VideoEpisode; updatedAt: number } | null = null;
  for (const video of videos) {
    const progress = getProgress(video.id);
    if (progress && progress.position > 0 && (!latest || progress.updatedAt > latest.updatedAt)) {
      latest = { video, updatedAt: progress.updatedAt };
    }
  }
  return latest ? latest.video : videos[0];
}

async function loadMeta(type: string, id: string): Promise<Meta> {
  if (isDemoId(id)) {
    const demo = getDemoMeta(id);
    if (!demo) throw new Error('This demo title could not be found.');
    return demo;
  }
  const addons = enabledAddons().filter((a) =>
    addonSupportsResource(a.manifest, 'meta', type, id),
  );
  const errors: string[] = [];
  for (const addon of addons) {
    try {
      return await fetchMeta(addon.manifestUrl, type, id);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Request failed.');
    }
  }
  throw new Error(
    addons.length === 0
      ? 'No metadata addon is installed for this title.'
      : `No installed addon returned details for this title. ${errors[0] ?? ''}`,
  );
}

export default function DetailScreen({
  type,
  id,
}: {
  type: string;
  id: string;
}) {
  const library = useLibrary();
  const unkernel = useUnkernelState();
  const unkernelSupported = isUnkernelSupported();
  const [serverEpoch, setServerEpoch] = useState(0);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedVideoId, setSelectedVideoId] = useState<string | null>(null);
  const [selectedSeason, setSelectedSeason] = useState<number | null>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [streams, setStreams] = useState<AggregateResult | null>(null);
  const [streamsLoading, setStreamsLoading] = useState(false);
  const [streamFilter, setStreamFilter] = useState<StreamFilter>('all');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [streamsHighlighted, setStreamsHighlighted] = useState(false);

  const streamsSectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => subscribeStreamingServers(() => setServerEpoch((e) => e + 1)), []);

  const handleBack = useCallback(() => {
    if (window.history.length > 1) {
      window.history.back();
    } else {
      navigate('/');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setMeta(null);
    setSelectedVideoId(null);
    setSelectedSeason(null);
    loadMeta(type, id)
      .then((loaded) => {
        if (cancelled) return;
        setMeta(loaded);
        setLoading(false);
        if (loaded.videos && loaded.videos.length > 0) {
          const initial = pickInitialEpisode(loaded.videos);
          setSelectedVideoId(initial.id);
          setSelectedSeason(initial.season ?? 1);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Could not load this title.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [type, id, reloadKey]);

  const selectedVideo: VideoEpisode | undefined = useMemo(
    () => meta?.videos?.find((v) => v.id === selectedVideoId),
    [meta, selectedVideoId],
  );

  const seasons = useMemo(() => {
    if (!meta?.videos) return [];
    return [...new Set(meta.videos.map((v) => v.season ?? 1))].sort((a, b) => a - b);
  }, [meta]);

  const visibleEpisodes = useMemo(() => {
    if (!meta?.videos) return [];
    const season = selectedSeason ?? seasons[0] ?? 1;
    return meta.videos
      .filter((v) => (v.season ?? 1) === season)
      .sort((a, b) => (a.episode ?? 0) - (b.episode ?? 0));
  }, [meta, selectedSeason, seasons]);

  const nextEpisode = useCallback(
    (currentId: string): NextEpisodeRef | undefined => {
      if (!meta?.videos) return undefined;
      const sorted = [...meta.videos].sort(
        (a, b) =>
          (a.season ?? 1) - (b.season ?? 1) || (a.episode ?? 0) - (b.episode ?? 0),
      );
      const index = sorted.findIndex((v) => v.id === currentId);
      const next = index >= 0 ? sorted[index + 1] : undefined;
      if (!next) return undefined;
      return {
        videoId: next.id,
        title: `${meta.name} — ${next.title ?? `S${next.season ?? 1}E${next.episode ?? 1}`}`,
        type: meta.type,
        metaId: meta.id,
        season: next.season,
        episode: next.episode,
      };
    },
    [meta],
  );

  // Streams for the current selection (movie, or the picked episode).
  useEffect(() => {
    if (!meta) return;
    let cancelled = false;
    setStreamsLoading(true);
    setStreams(null);
    setStreamFilter('all');
    setVisibleCount(PAGE_SIZE);
    const streamId = selectedVideo ? selectedVideo.id : meta.id;
    const demoStreams = selectedVideo ? selectedVideo.streams : meta.streams;
    aggregateStreams(meta.type, streamId, demoStreams)
      .then((result) => {
        if (!cancelled) {
          setStreams(result);
          setStreamsLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStreams({ streams: [], errors: ['Streams could not be loaded.'] });
          setStreamsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [meta, selectedVideo, serverEpoch]);

  const playEnriched = useCallback(
    (stream: EnrichedStream) => {
      const targetUrl = stream.playableUrl ?? stream.url;
      if (!meta || !stream.playable || !targetUrl) return;
      const videoId = selectedVideo?.id ?? meta.id;
      recordHistory({
        id: meta.id,
        type: meta.type,
        title: meta.name,
        poster: meta.poster,
        year: meta.year,
      });
      playStream({
        url: targetUrl,
        fallbackUrls: stream.fallbackUrls,
        title: selectedVideo
          ? `${meta.name} — ${selectedVideo.title ?? ''}`.trim()
          : meta.name,
        videoId,
        metaId: meta.id,
        metaType: meta.type,
        season: selectedVideo?.season,
        episode: selectedVideo?.episode,
        poster: meta.poster,
        year: meta.year,
        addonManifestUrl: stream.addonManifestUrl,
        next: selectedVideo ? nextEpisode(selectedVideo.id) : undefined,
      });
    },
    [meta, selectedVideo, nextEpisode],
  );

  const firstPlayable = useMemo(
    () => streams?.streams.find((s) => s.playable && (s.playableUrl ?? s.url)),
    [streams],
  );

  const scrollToStreams = useCallback(() => {
    streamsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setStreamsHighlighted(true);
    window.setTimeout(() => setStreamsHighlighted(false), 1800);
  }, []);

  const handlePrimaryPlay = useCallback(() => {
    if (streamsLoading) return;
    if (firstPlayable) {
      playEnriched(firstPlayable);
      return;
    }
    if (streams && streams.streams.length > 0) {
      scrollToStreams();
    }
  }, [streamsLoading, firstPlayable, playEnriched, streams, scrollToStreams]);

  const filteredStreams = useMemo(() => {
    const list = streams?.streams ?? [];
    switch (streamFilter) {
      case 'playable':
        return list.filter((s) => s.playable);
      case '4k':
        return list.filter((s) => s.badges.includes('4K'));
      case '1080p':
        return list.filter((s) => s.badges.includes('1080p'));
      case '720p':
        return list.filter((s) => s.badges.includes('720p'));
      default:
        return list;
    }
  }, [streams, streamFilter]);

  const displayedStreams = useMemo(
    () => filteredStreams.slice(0, visibleCount),
    [filteredStreams, visibleCount],
  );

  const onlyTorrents = useMemo(() => {
    const list = streams?.streams ?? [];
    return list.length > 0 && !firstPlayable && list.some((s) => s.kind === 'torrent');
  }, [streams, firstPlayable]);

  const copyMagnet = useCallback(async (key: string, magnetUrl: string) => {
    try {
      await navigator.clipboard.writeText(magnetUrl);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    } catch {
      /* clipboard blocked */
    }
  }, []);

  const libraryItem = meta
    ? {
        id: meta.id,
        type: meta.type,
        title: meta.name,
        poster: meta.poster,
        year: meta.year,
        overview: meta.description,
      }
    : null;

  const resumeProgress = selectedVideo
    ? getProgress(selectedVideo.id)
    : meta
      ? getProgress(meta.id)
      : undefined;
  const resumeFraction =
    resumeProgress && resumeProgress.duration > 0
      ? Math.min(1, resumeProgress.position / resumeProgress.duration)
      : 0;

  if (loading) {
    return (
      <main className="min-h-dvh bg-[var(--color-bg)] pb-safe" aria-label="Loading title">
        <div className="h-[44dvh] min-h-[290px] max-h-[460px] animate-pulse bg-[var(--color-surface)]" />
        <div className="px-4 pb-10 pt-5">
          <div className="h-7 w-2/3 animate-pulse rounded-lg bg-[var(--color-surface)]" />
          <div className="mt-3 h-4 w-1/2 animate-pulse rounded-lg bg-[var(--color-surface)]" />
          <div className="mt-5 flex gap-3">
            <div className="h-[50px] w-36 animate-pulse rounded-2xl bg-[var(--color-surface)]" />
            <div className="h-[50px] w-32 animate-pulse rounded-2xl bg-[var(--color-surface)]" />
          </div>
          <div className="mt-6 h-4 w-full animate-pulse rounded-lg bg-[var(--color-surface)]" />
          <div className="mt-2 h-4 w-5/6 animate-pulse rounded-lg bg-[var(--color-surface)]" />
        </div>
      </main>
    );
  }

  if (error || !meta) {
    return (
      <main className="min-h-dvh bg-[var(--color-bg)] px-4 pb-safe pt-safe">
        <div className="pt-3">
          <button
            type="button"
            onClick={handleBack}
            className="inline-flex min-h-[44px] items-center gap-2 text-sm font-medium text-[var(--color-text)]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back
          </button>
          <div className="mt-6 rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-5">
            <p className="font-semibold text-[var(--color-text)]">Could not load this title</p>
            <p className="mt-2 text-sm leading-snug text-[var(--color-dim)]">{error}</p>
            <button
              type="button"
              onClick={() => setReloadKey((k) => k + 1)}
              className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-2xl bg-[var(--color-accent)] px-5 text-sm font-semibold text-[var(--color-accent-ink)]"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Try again
            </button>
          </div>
        </div>
      </main>
    );
  }

  const inList = isInMyList(meta.id);
  const ratingValue = meta.imdbRating ?? meta.rating;
  const noStreamsAtAll = !streamsLoading && streams !== null && streams.streams.length === 0;

  return (
    <main className="min-h-dvh bg-[var(--color-bg)] pb-safe">
      {/* Edge-to-edge Hero */}
      <div className="relative">
        <div className="h-[44dvh] min-h-[290px] max-h-[460px] w-full overflow-hidden bg-[var(--color-surface)]">
          {(meta.background || meta.poster) && (
            <img
              src={meta.background ?? meta.poster}
              alt=""
              className="h-full w-full object-cover"
              loading="eager"
              fetchPriority="high"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[var(--color-bg)] via-[var(--color-bg)]/35 to-black/45" />
        </div>

        {/* Floating top bar */}
        <div className="pointer-events-none absolute inset-x-0 top-[calc(env(safe-area-inset-top,0px)+12px)] z-10 flex items-center justify-between px-3">
          <button
            type="button"
            onClick={handleBack}
            aria-label="Go back"
            className="nuvio-glass pointer-events-auto inline-flex h-[44px] w-[44px] items-center justify-center rounded-full border border-white/15 text-[var(--color-text)] shadow-lg transition active:scale-95"
          >
            <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          </button>
          {isDemoId(meta.id) && (
            <span className="nuvio-glass pointer-events-auto rounded-full border border-white/15 px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-amber-300">
              DEMO
            </span>
          )}
        </div>
      </div>

      <div className="px-4 pb-10">
        <h1 className="mt-2 text-[28px] font-bold leading-tight tracking-tight text-[var(--color-text)]">
          {meta.name}
        </h1>
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[var(--color-dim)]">
          {meta.releaseInfo ?? meta.year ? <span>{meta.releaseInfo ?? meta.year}</span> : null}
          {meta.runtime ? (
            <>
              {(meta.releaseInfo ?? meta.year) && <span aria-hidden="true">·</span>}
              <span>{meta.runtime}</span>
            </>
          ) : null}
          {ratingValue ? (
            <>
              {(meta.releaseInfo ?? meta.year ?? meta.runtime) && <span aria-hidden="true">·</span>}
              <span className="inline-flex items-center gap-1 font-medium text-[var(--color-text)]">
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                {ratingValue}
              </span>
            </>
          ) : null}
        </div>
        {meta.genres && meta.genres.length > 0 && (
          <p className="mt-1.5 text-sm text-[var(--color-dim)]">{meta.genres.join(' · ')}</p>
        )}

        {meta.description && (
          <div className="mt-4">
            <p
              className={`text-[15px] leading-relaxed text-[var(--color-text)]/90 ${
                overviewOpen ? '' : 'line-clamp-3'
              }`}
            >
              {meta.description}
            </p>
            <button
              type="button"
              onClick={() => setOverviewOpen((o) => !o)}
              className="mt-1 inline-flex min-h-[36px] items-center text-sm font-medium text-[var(--color-accent)]"
            >
              {overviewOpen ? 'Show less' : 'Read more'}
            </button>
          </div>
        )}

        {/* Primary Actions */}
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handlePrimaryPlay}
            disabled={streamsLoading || noStreamsAtAll}
            className="inline-flex min-h-[50px] items-center justify-center gap-2 rounded-2xl bg-[var(--color-accent)] px-6 text-base font-semibold text-[var(--color-accent-ink)] transition active:scale-[0.98] disabled:opacity-50"
          >
            {streamsLoading ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
                Loading streams…
              </>
            ) : firstPlayable ? (
              <>
                <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                {resumeProgress && resumeProgress.position > 0
                  ? `Resume · ${formatTime(resumeProgress.duration - resumeProgress.position)}`
                  : 'Play'}
              </>
            ) : onlyTorrents ? (
              <>
                <Magnet className="h-4 w-4" aria-hidden="true" />
                View {streams?.streams.length ?? ''} Torrent Sources
              </>
            ) : (
              <>
                <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                No Streams
              </>
            )}
          </button>
          {libraryItem && (
            <button
              type="button"
              aria-pressed={inList}
              onClick={() => toggleList(libraryItem)}
              className="nuvio-glass inline-flex min-h-[50px] items-center gap-2 rounded-2xl border border-[var(--color-line)] px-5 text-sm font-medium text-[var(--color-text)] transition active:scale-[0.98]"
            >
              {inList ? (
                <Check className="h-4 w-4 text-[var(--color-accent)]" aria-hidden="true" />
              ) : (
                <Plus className="h-4 w-4" aria-hidden="true" />
              )}
              My List
            </button>
          )}
          {resumeProgress && resumeProgress.position > 0 && (
            <button
              type="button"
              onClick={() => {
                removeProgress(selectedVideo?.id ?? meta.id);
                recordHistory(libraryItem ?? { id: meta.id, title: meta.name });
              }}
              className="inline-flex min-h-[50px] items-center gap-2 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] px-4 text-sm font-medium text-[var(--color-text)] transition active:scale-[0.98]"
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              Mark watched
            </button>
          )}
        </div>
        {resumeFraction > 0 && (
          <div
            className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-surface-2)]"
            aria-hidden="true"
          >
            <div
              className="h-full rounded-full bg-[var(--color-accent)]"
              style={{ width: `${Math.round(resumeFraction * 100)}%` }}
            />
          </div>
        )}

        {/* Cast */}
        {meta.cast && meta.cast.length > 0 && (
          <section className="mt-7">
            <h2 className="text-lg font-semibold text-[var(--color-text)]">Cast</h2>
            <div className="no-scrollbar -mx-4 mt-3 flex gap-3 overflow-x-auto px-4">
              {meta.cast.map((person) => (
                <div key={person} className="w-[72px] shrink-0 text-center">
                  <div
                    className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-[var(--color-line)] bg-[var(--color-surface)]"
                    aria-hidden="true"
                  >
                    <User className="h-6 w-6 text-[var(--color-dim)]" />
                  </div>
                  <p className="mt-2 line-clamp-2 text-xs leading-tight text-[var(--color-dim)]">
                    {person}
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Episodes */}
        {meta.videos && meta.videos.length > 0 && (
          <section className="mt-8">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="text-lg font-semibold text-[var(--color-text)]">Episodes</h2>
              {seasons.length > 1 && (
                <div
                  className="no-scrollbar flex gap-2 overflow-x-auto py-0.5"
                  role="tablist"
                  aria-label="Season"
                >
                  {seasons.map((season) => {
                    const isSelected = selectedSeason === season;
                    return (
                      <button
                        key={season}
                        type="button"
                        role="tab"
                        aria-selected={isSelected}
                        onClick={() => {
                          setSelectedSeason(season);
                          const first = meta.videos?.find((v) => (v.season ?? 1) === season);
                          if (first) setSelectedVideoId(first.id);
                        }}
                        className={`inline-flex min-h-[38px] shrink-0 items-center rounded-full border px-4 text-sm font-medium transition ${
                          isSelected
                            ? 'border-transparent bg-[var(--color-accent)] text-[var(--color-accent-ink)]'
                            : 'border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-dim)]'
                        }`}
                      >
                        S{season}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <ul className="mt-3 divide-y divide-[var(--color-line)]">
              {visibleEpisodes.map((episode) => {
                const progress = getProgress(episode.id);
                const active = episode.id === selectedVideoId;
                return (
                  <li key={episode.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedVideoId(episode.id)}
                      aria-pressed={active}
                      className={`flex w-full items-start gap-3 rounded-xl px-2 py-3 text-left transition ${
                        active ? 'bg-[var(--color-surface)]' : ''
                      }`}
                    >
                      <span className="relative mt-0.5 h-[63px] w-[112px] shrink-0 overflow-hidden rounded-lg bg-[var(--color-surface-2)]">
                        {episode.thumbnail && (
                          <img
                            src={episode.thumbnail}
                            alt=""
                            loading="lazy"
                            className="h-full w-full object-cover"
                          />
                        )}
                        {progress && progress.duration > 0 && (
                          <span className="absolute inset-x-0 bottom-0 h-1 bg-black/60">
                            <span
                              className="block h-full bg-[var(--color-accent)]"
                              style={{
                                width: `${Math.min(100, (progress.position / progress.duration) * 100)}%`,
                              }}
                            />
                          </span>
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium text-[var(--color-text)]">
                          {episode.episode}. {episode.title ?? `Episode ${episode.episode ?? ''}`}
                        </span>
                        {episode.overview && (
                          <span className="mt-1 line-clamp-2 block text-xs leading-snug text-[var(--color-dim)]">
                            {episode.overview}
                          </span>
                        )}
                      </span>
                      {active && (
                        <CheckCircle2
                          className="ml-auto mt-1 h-5 w-5 shrink-0 text-[var(--color-accent)]"
                          aria-label="Selected"
                        />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 text-xs text-[var(--color-dim)]">
              Pick an episode, then choose a stream below.
            </p>
          </section>
        )}

        {/* Streams */}
        <section
          ref={streamsSectionRef}
          className="mt-8 scroll-mt-6"
          aria-labelledby="streams-heading"
        >
          <h2 id="streams-heading" className="text-lg font-semibold text-[var(--color-text)]">
            Streams
            {streams ? ` · ${streams.streams.length}` : ''}
          </h2>

          {streamsLoading && (
            <div className="mt-3 space-y-2.5" aria-label="Loading streams">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-[68px] animate-pulse rounded-2xl bg-[var(--color-surface)]"
                />
              ))}
            </div>
          )}

          {!streamsLoading && streams && streams.streams.length === 0 && (
            <p className="mt-3 text-sm leading-snug text-[var(--color-dim)]">
              No streams found for this title from your installed addons.
              {streams.errors.length > 0 && (
                <span className="mt-1 block text-[var(--color-dim)]/80">{streams.errors[0]}</span>
              )}
            </p>
          )}

          {/* Single sleek banner when only P2P torrent streams are available */}
          {!streamsLoading && onlyTorrents && (
            <div
              className={`mt-3 rounded-2xl border bg-[var(--color-surface)] p-4 transition-all duration-300 ${
                streamsHighlighted
                  ? 'border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]/30'
                  : 'border-[var(--color-line)]'
              }`}
            >
              <div className="flex items-start gap-3">
                <Info
                  className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-accent)]"
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-[var(--color-text)]">
                    Direct browser playback requires HTTP or debrid streams
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--color-dim)]">
                    Browsers cannot stream raw P2P torrents directly. Connect a local Stremio
                    Streaming Server in Settings, use a debrid-configured addon, or open a magnet
                    link below in your torrent client.
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {unkernelSupported && (
                      <button
                        type="button"
                        disabled={
                          unkernel.status === 'booting' || unkernel.status === 'installing'
                        }
                        onClick={() => void startUnkernelServer().catch(() => undefined)}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-[var(--color-accent)] px-3.5 text-xs font-semibold text-[var(--color-accent-ink)] transition active:scale-95 disabled:opacity-60"
                      >
                        {unkernel.status === 'booting' || unkernel.status === 'installing' ? (
                          <>
                            <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            {unkernel.status === 'booting' ? 'Booting VM...' : 'Installing...'}
                          </>
                        ) : (
                          <>
                            <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
                            Start In-Browser VM
                          </>
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => navigate('/settings')}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-[var(--color-surface-2)] px-3.5 text-xs font-semibold text-[var(--color-text)] ring-1 ring-white/10 transition hover:bg-white/15 active:scale-95"
                    >
                      <Server className="h-3.5 w-3.5 text-[var(--color-accent)]" aria-hidden="true" />
                      Configure Streaming Server
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Quality filter chips */}
          {!streamsLoading && streams && streams.streams.length > 0 && (
            <div
              className="no-scrollbar mt-3 flex gap-2 overflow-x-auto pb-1"
              role="tablist"
              aria-label="Filter streams"
            >
              {(
                [
                  ['all', 'All'],
                  ['playable', 'Playable'],
                  ['4k', '4K'],
                  ['1080p', '1080p'],
                  ['720p', '720p'],
                ] as Array<[StreamFilter, string]>
              ).map(([value, label]) => {
                const active = streamFilter === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setStreamFilter(value);
                      setVisibleCount(PAGE_SIZE);
                    }}
                    className={`inline-flex min-h-[34px] shrink-0 items-center rounded-full border px-3.5 text-xs font-medium transition ${
                      active
                        ? 'border-transparent bg-[var(--color-accent)] text-[var(--color-accent-ink)]'
                        : 'border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-dim)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}

          {!streamsLoading && streams && streams.streams.length > 0 && filteredStreams.length === 0 && (
            <p className="mt-4 text-sm text-[var(--color-dim)]">
              No streams match this filter. Try switching back to All.
            </p>
          )}

          <ul className="mt-3 space-y-2.5">
            {displayedStreams.map((stream, index) => {
              const key = `${stream.addonManifestUrl ?? ''}|${index}`;
              const primaryLabel = stream.cleanTitle;
              const filename = stream.behaviorHints?.filename;
              const secondaryLabel =
                filename && filename !== primaryLabel ? filename : undefined;
              const targetUrl = stream.playableUrl ?? stream.url;
              const isPlayable = Boolean(stream.playable && targetUrl);

              const metadataBadges = (
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--color-dim)]">
                    {stream.addonName}
                  </span>
                  {stream.badges.map((badge) => (
                    <span
                      key={badge}
                      className="rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--color-text)]"
                    >
                      {badge}
                    </span>
                  ))}
                  {stream.fileSize && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--color-dim)]">
                      <HardDrive className="h-3 w-3" aria-hidden="true" />
                      {stream.fileSize}
                    </span>
                  )}
                  {stream.seeders !== undefined && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--color-dim)]">
                      <Users className="h-3 w-3" aria-hidden="true" />
                      {stream.seeders}
                    </span>
                  )}
                </span>
              );

              const body = (
                <span className="min-w-0 flex-1">
                  {metadataBadges}
                  <span className="mt-1 line-clamp-2 block break-words [overflow-wrap:anywhere] text-sm font-medium text-[var(--color-text)]">
                    {primaryLabel}
                  </span>
                  {secondaryLabel && (
                    <span className="mt-0.5 line-clamp-1 block break-words [overflow-wrap:anywhere] text-xs text-[var(--color-dim)]">
                      {secondaryLabel}
                    </span>
                  )}
                </span>
              );

              return (
                <li key={key}>
                  {isPlayable ? (
                    <button
                      type="button"
                      onClick={() => playEnriched(stream)}
                      className="flex min-h-[60px] w-full items-center gap-3 overflow-hidden rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] px-4 py-3 text-left transition hover:border-white/20 active:scale-[0.99] active:bg-[var(--color-surface-2)]"
                    >
                      {body}
                      <Play
                        className="h-4 w-4 shrink-0 fill-current text-[var(--color-accent)]"
                        aria-hidden="true"
                      />
                    </button>
                  ) : stream.kind === 'external' && stream.externalUrl ? (
                    <a
                      href={stream.externalUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="flex min-h-[60px] w-full items-center gap-3 overflow-hidden rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] px-4 py-3 transition hover:border-white/20 active:bg-[var(--color-surface-2)]"
                    >
                      {body}
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--color-dim)]">
                        Open
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    </a>
                  ) : (
                    <div className="overflow-hidden rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] px-4 py-3">
                      <div className="flex items-start gap-3">{body}</div>
                      {stream.magnetUrl && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-2">
                          <a
                            href={stream.magnetUrl}
                            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-[var(--color-surface-2)] px-3 text-xs font-medium text-[var(--color-text)] ring-1 ring-white/10 transition hover:bg-white/15 active:scale-95"
                          >
                            <Magnet className="h-3.5 w-3.5 text-[var(--color-accent)]" aria-hidden="true" />
                            Open magnet
                          </a>
                          <button
                            type="button"
                            onClick={() => void copyMagnet(key, stream.magnetUrl!)}
                            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-[var(--color-surface-2)] px-3 text-xs font-medium text-[var(--color-dim)] ring-1 ring-white/10 transition hover:text-[var(--color-text)] active:scale-95"
                          >
                            {copiedKey === key ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                Copy magnet
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {filteredStreams.length > visibleCount && (
            <button
              type="button"
              onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
              className="mt-4 inline-flex min-h-[44px] w-full items-center justify-center rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] px-4 text-sm font-medium text-[var(--color-text)] transition hover:bg-[var(--color-surface-2)] active:scale-[0.99]"
            >
              Show more streams ({filteredStreams.length - visibleCount} remaining)
            </button>
          )}
        </section>

        {/* Avoid unused warning for library subscription re-render */}
        <span className="hidden">{library.myList.length}</span>
      </div>
    </main>
  );
}
