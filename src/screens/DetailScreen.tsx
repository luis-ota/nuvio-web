import { useCallback, useEffect, useMemo, useState } from 'react';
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

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setMeta(null);
    loadMeta(type, id)
      .then((loaded) => {
        if (cancelled) return;
        setMeta(loaded);
        setLoading(false);
        if (loaded.videos && loaded.videos.length > 0) {
          const first = loaded.videos[0];
          setSelectedVideoId(first.id);
          setSelectedSeason(first.season ?? 1);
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
      ? resumeProgress.position / resumeProgress.duration
      : 0;

  if (loading) {
    return (
      <main className="pb-10" aria-label="Loading title">
        <div className="h-[42dvh] min-h-[280px] animate-pulse bg-zinc-800" />
        <div className="px-4 pt-5">
          <div className="h-7 w-2/3 animate-pulse rounded bg-zinc-800" />
          <div className="mt-3 h-4 w-1/2 animate-pulse rounded bg-zinc-800" />
          <div className="mt-5 flex gap-3">
            <div className="h-[48px] w-32 animate-pulse rounded-full bg-zinc-800" />
            <div className="h-[48px] w-32 animate-pulse rounded-full bg-zinc-800" />
          </div>
          <div className="mt-6 h-4 w-full animate-pulse rounded bg-zinc-800" />
          <div className="mt-2 h-4 w-5/6 animate-pulse rounded bg-zinc-800" />
        </div>
      </main>
    );
  }

  if (error || !meta) {
    return (
      <main className="px-4 pb-10 pt-6">
        <button
          type="button"
          onClick={() => navigate('/')}
          className="inline-flex min-h-[44px] items-center text-sm font-medium text-zinc-200"
        >
          ← Back
        </button>
        <div className="mt-6 rounded-2xl border border-white/10 bg-zinc-900 p-4">
          <p className="font-semibold">Couldn't load this title</p>
          <p className="mt-2 text-sm leading-snug text-zinc-400">{error}</p>
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="mt-4 inline-flex min-h-[44px] items-center rounded-full bg-white px-5 text-sm font-semibold text-black"
          >
            Try again
          </button>
        </div>
      </main>
    );
  }

  const inList = isInMyList(meta.id);
  const firstPlayable = streams?.streams.find((s) => s.playable && s.url);

  return (
    <main className="pb-12">
      {/* Hero */}
      <div className="relative">
        <div className="h-[42dvh] min-h-[280px] w-full overflow-hidden bg-zinc-900">
          {(meta.background || meta.poster) && (
            <img
              src={meta.background ?? meta.poster}
              alt=""
              className="h-full w-full object-cover"
              loading="eager"
              fetchPriority="high"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#0b0b0f] via-black/25 to-black/40" />
        </div>
        <button
          type="button"
          onClick={() => window.history.back()}
          aria-label="Go back"
          className="pt-safe absolute left-3 top-3 inline-flex h-[44px] w-[44px] items-center justify-center rounded-full bg-black/55 text-xl text-white backdrop-blur"
        >
          ‹
        </button>
        {isDemoId(meta.id) && (
          <span className="absolute right-3 top-3 rounded-full bg-amber-400 px-3 py-1 text-xs font-bold text-black">
            DEMO
          </span>
        )}
      </div>

      <div className="px-4">
        <h1 className="mt-4 text-[28px] font-bold leading-tight">{meta.name}</h1>
        <p className="mt-2 text-sm text-zinc-300">
          {[meta.releaseInfo ?? meta.year, meta.runtime, meta.imdbRating ?? meta.rating ? `★ ${meta.imdbRating ?? meta.rating}` : null]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {meta.genres && meta.genres.length > 0 && (
          <p className="mt-1 text-sm text-zinc-400">{meta.genres.join(' · ')}</p>
        )}

        {meta.description && (
          <div className="mt-4">
            <p className={`text-[15px] leading-relaxed text-zinc-200 ${overviewOpen ? '' : 'line-clamp-3'}`}>
              {meta.description}
            </p>
            <button
              type="button"
              onClick={() => setOverviewOpen((o) => !o)}
              className="mt-1 inline-flex min-h-[36px] items-center text-sm font-medium text-white"
            >
              {overviewOpen ? 'Show less' : 'Read more'}
            </button>
          </div>
        )}

        {/* Actions */}
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={playFirst}
            disabled={!firstPlayable}
            className="inline-flex min-h-[52px] items-center gap-2 rounded-full bg-white px-7 text-base font-semibold text-black disabled:opacity-40"
          >
            <span aria-hidden="true">▶</span>
            {resumeProgress && resumeProgress.position > 0
              ? `Resume · ${formatTime(resumeProgress.duration - resumeProgress.position)}`
              : 'Play'}
          </button>
          {libraryItem && (
            <button
              type="button"
              aria-pressed={inList}
              onClick={() => toggleList(libraryItem)}
              className="inline-flex min-h-[52px] items-center rounded-full bg-zinc-800 px-5 text-sm font-medium ring-1 ring-white/10"
            >
              {inList ? '✓ My List' : '+ My List'}
            </button>
          )}
          {resumeProgress && resumeProgress.position > 0 && (
            <button
              type="button"
              onClick={() => {
                removeProgress(selectedVideo?.id ?? meta.id);
                recordHistory(libraryItem ?? { id: meta.id, title: meta.name });
              }}
              className="inline-flex min-h-[52px] items-center rounded-full bg-zinc-800 px-5 text-sm font-medium ring-1 ring-white/10"
            >
              Mark watched
            </button>
          )}
        </div>
        {resumeFraction > 0 && (
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800" aria-hidden="true">
            <div className="h-full bg-white" style={{ width: `${Math.round(resumeFraction * 100)}%` }} />
          </div>
        )}

        {/* Cast */}
        {meta.cast && meta.cast.length > 0 && (
          <section className="mt-7">
            <h2 className="text-lg font-semibold">Cast</h2>
            <div className="no-scrollbar -mx-4 mt-3 flex gap-4 overflow-x-auto px-4">
              {meta.cast.map((person) => (
                <div key={person} className="w-16 shrink-0 text-center">
                  <div className="flex h-16 w-16 items-center justify-center rounded-full bg-zinc-800 text-lg font-semibold" aria-hidden="true">
                    {person.slice(0, 1)}
                  </div>
                  <p className="mt-2 line-clamp-2 text-xs leading-tight text-zinc-300">{person}</p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Episodes */}
        {meta.videos && meta.videos.length > 0 && (
          <section className="mt-8">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">Episodes</h2>
              {seasons.length > 1 && (
                <div className="flex gap-2" role="tablist" aria-label="Season">
                  {seasons.map((season) => (
                    <button
                      key={season}
                      type="button"
                      role="tab"
                      aria-selected={selectedSeason === season}
                      onClick={() => {
                        setSelectedSeason(season);
                        const first = meta.videos?.find((v) => (v.season ?? 1) === season);
                        if (first) setSelectedVideoId(first.id);
                      }}
                      className={`inline-flex min-h-[40px] items-center rounded-full px-4 text-sm font-medium ring-1 ${
                        selectedSeason === season
                          ? 'bg-white text-black ring-white'
                          : 'bg-zinc-900 text-zinc-200 ring-white/10'
                      }`}
                    >
                      S{season}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <ul className="mt-3 divide-y divide-white/5">
              {visibleEpisodes.map((episode) => {
                const progress = getProgress(episode.id);
                const active = episode.id === selectedVideoId;
                return (
                  <li key={episode.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedVideoId(episode.id)}
                      aria-pressed={active}
                      className="flex w-full items-start gap-3 py-3 text-left"
                    >
                      <span className="relative mt-0.5 h-[63px] w-[112px] shrink-0 overflow-hidden rounded-lg bg-zinc-800">
                        {episode.thumbnail && (
                          <img src={episode.thumbnail} alt="" loading="lazy" className="h-full w-full object-cover" />
                        )}
                        {progress && progress.duration > 0 && (
                          <span className="absolute inset-x-0 bottom-0 h-1 bg-black/60">
                            <span
                              className="block h-full bg-white"
                              style={{ width: `${Math.min(100, (progress.position / progress.duration) * 100)}%` }}
                            />
                          </span>
                        )}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">
                          {episode.episode}. {episode.title ?? `Episode ${episode.episode ?? ''}`}
                        </span>
                        {episode.overview && (
                          <span className="mt-1 line-clamp-2 block text-sm leading-snug text-zinc-400">
                            {episode.overview}
                          </span>
                        )}
                      </span>
                      {active && <span className="ml-auto shrink-0 text-white" aria-label="Selected">●</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="text-xs text-zinc-500">Pick an episode, then choose a stream below.</p>
          </section>
        )}

        {/* Streams */}
        <section className="mt-8" aria-labelledby="streams-heading">
          <h2 id="streams-heading" className="text-lg font-semibold">
            Streams
            {streams ? ` · ${streams.streams.length}` : ''}
          </h2>

          {streamsLoading && (
            <div className="mt-3 space-y-2" aria-label="Loading streams">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-[64px] animate-pulse rounded-xl bg-zinc-800" />
              ))}
            </div>
          )}

          {!streamsLoading && streams && streams.streams.length === 0 && (
            <p className="mt-3 text-sm leading-snug text-zinc-400">
              No streams found for this title from your installed addons.
              {streams.errors.length > 0 && (
                <span className="mt-1 block text-zinc-500">{streams.errors[0]}</span>
              )}
            </p>
          )}

          <ul className="mt-3 space-y-2">
            {streams?.streams.map((stream, index) => {
              const label = stream.title ?? stream.behaviorHints?.filename ?? stream.name ?? 'Stream';
              const row = (
                <>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
                        {stream.addonName}
                      </span>
                      {stream.badges.map((badge) => (
                        <span
                          key={badge}
                          className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-100"
                        >
                          {badge}
                        </span>
                      ))}
                    </span>
                    <span className="mt-0.5 line-clamp-2 block text-sm text-zinc-100">{label}</span>
                    <span className="block truncate text-xs text-zinc-500">
                      {stream.behaviorHints?.filename ?? stream.name ?? ''}
                    </span>
                  </span>
                  {stream.kind === 'web' && stream.playable && (
                    <span aria-hidden="true" className="text-lg">▶</span>
                  )}
                </>
              );
              return (
                <li key={`${stream.addonManifestUrl ?? ''}|${index}`}>
                  {stream.kind === 'web' && stream.playable && stream.url ? (
                    <button
                      type="button"
                      onClick={() => playEnriched(stream)}
                      className="flex min-h-[56px] w-full items-center gap-3 rounded-xl bg-zinc-900 px-4 py-3 text-left ring-1 ring-white/10 active:bg-zinc-800"
                    >
                      {row}
                    </button>
                  ) : stream.kind === 'external' && stream.externalUrl ? (
                    <a
                      href={stream.externalUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="flex min-h-[56px] w-full items-center gap-3 rounded-xl bg-zinc-900 px-4 py-3 ring-1 ring-white/10"
                    >
                      {row}
                      <span className="text-xs text-zinc-400">Open ↗</span>
                    </a>
                  ) : (
                    <div className="rounded-xl bg-zinc-900/60 px-4 py-3 ring-1 ring-white/5">
                      <div className="flex items-center gap-3">{row}</div>
                      <p className="mt-1 text-xs leading-snug text-zinc-500">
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
            <p className="mt-3 text-xs leading-snug text-zinc-500">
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
