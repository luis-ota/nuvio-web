import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronLeft,
  ExternalLink,
  Play,
  Plus,
  RefreshCw,
  Star,
  User,
  Users,
} from 'lucide-react';
import { fetchMeta } from '../lib/addon-client';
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
import type { Meta, VideoEpisode } from '../lib/types';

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
  const addons = enabledAddons();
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
      ? 'No addons installed, so details can only come from the demo catalog.'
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
  const [meta, setMeta] = useState<Meta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedVideoId, setSelectedVideoId] = useState<string | null>(null);
  const [selectedSeason, setSelectedSeason] = useState<number | null>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [streams, setStreams] = useState<AggregateResult | null>(null);
  const [streamsLoading, setStreamsLoading] = useState(false);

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
  }, [meta, selectedVideo]);

  const playEnriched = useCallback(
    (stream: EnrichedStream) => {
      if (!meta || !stream.playable || !stream.url) return;
      const videoId = selectedVideo?.id ?? meta.id;
      recordHistory({
        id: meta.id,
        type: meta.type,
        title: meta.name,
        poster: meta.poster,
        year: meta.year,
      });
      playStream({
        url: stream.url,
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

  const playFirst = useCallback(() => {
    const first = streams?.streams.find((s) => s.playable && s.url);
    if (first) playEnriched(first);
  }, [streams, playEnriched]);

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
  const firstPlayable = streams?.streams.find((s) => s.playable && s.url);
  const ratingValue = meta.imdbRating ?? meta.rating;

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
            onClick={playFirst}
            disabled={!firstPlayable}
            className="inline-flex min-h-[50px] items-center justify-center gap-2 rounded-2xl bg-[var(--color-accent)] px-6 text-base font-semibold text-[var(--color-accent-ink)] transition active:scale-[0.98] disabled:opacity-40"
          >
            <Play className="h-4 w-4 fill-current" aria-hidden="true" />
            {resumeProgress && resumeProgress.position > 0
              ? `Resume · ${formatTime(resumeProgress.duration - resumeProgress.position)}`
              : 'Play'}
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
        <section className="mt-8" aria-labelledby="streams-heading">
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

          <ul className="mt-3 space-y-2.5">
            {streams?.streams.map((stream, index) => {
              const primaryLabel =
                stream.title ?? stream.behaviorHints?.filename ?? stream.name ?? 'Stream';
              const fallbackSecondary =
                stream.title !== undefined
                  ? (stream.behaviorHints?.filename ?? stream.name)
                  : undefined;
              const secondaryLabel = stream.description ?? fallbackSecondary;
              const row = (
                <>
                  <span className="min-w-0 flex-1">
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
                      {stream.seeders !== undefined && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--color-dim)]">
                          <Users className="h-3 w-3" aria-hidden="true" />
                          {stream.seeders}
                        </span>
                      )}
                    </span>
                    <span className="mt-1 line-clamp-2 block text-sm font-medium text-[var(--color-text)]">
                      {primaryLabel}
                    </span>
                    {secondaryLabel && secondaryLabel !== primaryLabel && (
                      <span className="mt-0.5 line-clamp-2 block text-xs text-[var(--color-dim)]">
                        {secondaryLabel}
                      </span>
                    )}
                  </span>
                  {stream.kind === 'web' && stream.playable && (
                    <Play
                      className="h-4 w-4 shrink-0 fill-current text-[var(--color-accent)]"
                      aria-hidden="true"
                    />
                  )}
                </>
              );
              return (
                <li key={`${stream.addonManifestUrl ?? ''}|${index}`}>
                  {stream.kind === 'web' && stream.playable && stream.url ? (
                    <button
                      type="button"
                      onClick={() => playEnriched(stream)}
                      className="flex min-h-[60px] w-full items-center gap-3 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] px-4 py-3 text-left transition active:scale-[0.99] active:bg-[var(--color-surface-2)]"
                    >
                      {row}
                    </button>
                  ) : stream.kind === 'external' && stream.externalUrl ? (
                    <a
                      href={stream.externalUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="flex min-h-[60px] w-full items-center gap-3 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] px-4 py-3 transition active:bg-[var(--color-surface-2)]"
                    >
                      {row}
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--color-dim)]">
                        Open
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    </a>
                  ) : (
                    <div className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)]/60 px-4 py-3">
                      <div className="flex items-center gap-3">{row}</div>
                      <p className="mt-1.5 text-xs leading-snug text-[var(--color-dim)]">
                        {stream.kind === 'torrent'
                          ? "Torrent stream — browsers can't play torrents directly. Use an addon that returns direct (debrid) links, or play this in a desktop/TV app."
                          : "This stream can't play in a browser."}
                      </p>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {streams && streams.streams.some((s) => s.kind === 'torrent') && (
            <p className="mt-3 text-xs leading-snug text-[var(--color-dim)]">
              Tip: addons with debrid integration return direct links above —
              those play instantly here.
            </p>
          )}
        </section>

        {/* Avoid unused warning for library subscription re-render */}
        <span className="hidden">{library.myList.length}</span>
      </div>
    </main>
  );
}
