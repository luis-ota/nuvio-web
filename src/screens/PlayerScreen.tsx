import { useCallback, useEffect, useRef, useState } from 'react';
import { attachPlayer } from '../lib/player';
import {
  getProgress,
  recordHistory,
  removeProgress,
  setProgress,
} from '../lib/library-store';
import { getPendingPlay, metaPath, navigate, type PlayRequest } from '../lib/nav';
import { aggregateStreams, aggregateSubtitles } from '../lib/streams';

interface SubTrack {
  label: string;
  lang: string;
  blobUrl?: string;
  element?: HTMLTrackElement;
  unsupported?: boolean;
}

function srtToVtt(text: string): string | null {
  if (text.includes('[Script Info]')) return null; // ASS — not converted in v1
  const hasVtt = text.trimStart().startsWith('WEBVTT');
  const body = hasVtt
    ? text
    : `WEBVTT\n\n${text.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')}`;
  return body;
}

function fmt(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const s = Math.floor(seconds % 60);
  const m = Math.floor((seconds / 60) % 60);
  const h = Math.floor(seconds / 3600);
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

const RATES = [1, 1.25, 1.5, 2, 0.5];

export default function PlayerScreen() {
  const initial = getPendingPlay();
  const [current, setCurrent] = useState<PlayRequest | null>(initial);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [chrome, setChrome] = useState(true);
  const [rateIndex, setRateIndex] = useState(0);
  const [muted, setMuted] = useState(false);
  const [tracks, setTracks] = useState<SubTrack[]>([]);
  const [activeTrack, setActiveTrack] = useState<number>(-1); // -1 = off
  const [showSubtitles, setShowSubtitles] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [endedNext, setEndedNext] = useState<PlayRequest | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [seekFlash, setSeekFlash] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hideTimer = useRef<number | null>(null);
  const flashTimer = useRef<number | null>(null);
  const currentRef = useRef<PlayRequest | null>(initial);
  currentRef.current = current;

  const pokeChrome = useCallback(() => {
    setChrome(true);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      const v = videoRef.current;
      if (v && !v.paused) setChrome(false);
    }, 3000);
  }, []);

  const flashSeek = useCallback((label: string) => {
    setSeekFlash(label);
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setSeekFlash(null), 600);
  }, []);

  const saveProgress = useCallback(() => {
    const video = videoRef.current;
    const req = currentRef.current;
    if (!video || !req || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const fraction = video.currentTime / video.duration;
    if (fraction >= 0.95) {
      removeProgress(req.videoId);
      return;
    }
    setProgress(req.videoId, video.currentTime, video.duration, {
      title: req.title,
      poster: req.poster,
      type: req.metaType,
      year: req.year,
      metaId: req.metaId,
      season: req.season,
      episode: req.episode,
    });
  }, []);

  // Attach the stream.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !current) return;
    setError(null);
    setReady(false);
    setEndedNext(null);
    setCountdown(null);
    const handle = attachPlayer(video, current.url, (message) => setError(message));
    const resume = getProgress(current.videoId);
    const onLoaded = () => {
      setReady(true);
      setDuration(video.duration || 0);
      if (resume && resume.position > 5 && resume.duration > 0 && resume.position / resume.duration < 0.95) {
        try {
          video.currentTime = resume.position;
        } catch {
          /* not seekable yet — fine */
        }
      }
      video.play().catch(() => undefined);
    };
    const onTime = () => {
      setTime(video.currentTime);
      if (video.duration) setDuration(video.duration);
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => {
      setPlaying(false);
      saveProgress();
    };
    const onEnded = async () => {
      saveProgress();
      const req = currentRef.current;
      if (req?.metaId) {
        recordHistory({
          id: req.metaId,
          type: req.metaType,
          title: req.title,
          poster: req.poster,
          year: req.year,
        });
      }
      if (req?.next) {
        try {
          const { streams } = await aggregateStreams(req.next.type, req.next.videoId);
          const first = streams.find((s) => s.playable && s.url);
          if (first?.url) {
            setEndedNext({
              url: first.url,
              title: req.next.title,
              videoId: req.next.videoId,
              metaId: req.next.metaId,
              metaType: req.next.type,
              season: req.next.season,
              episode: req.next.episode,
              poster: req.poster,
              year: req.year,
              addonManifestUrl: first.addonManifestUrl,
            });
            setCountdown(10);
          }
        } catch {
          /* ended overlay simply won't offer next episode */
        }
      }
    };
    video.addEventListener('loadedmetadata', onLoaded);
    video.addEventListener('timeupdate', onTime);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onEnded);
    return () => {
      handle.destroy();
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('timeupdate', onTime);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onEnded);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, reloadNonce]);

  // Periodic progress saving + on pagehide.
  useEffect(() => {
    const interval = window.setInterval(saveProgress, 5000);
    const onHide = () => saveProgress();
    window.addEventListener('pagehide', onHide);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('pagehide', onHide);
    };
  }, [saveProgress]);

  // Next-episode countdown.
  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      if (endedNext) {
        setCurrent(endedNext);
        setEndedNext(null);
        setCountdown(null);
      }
      return;
    }
    const timer = window.setTimeout(() => setCountdown((c) => (c === null ? null : c - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [countdown, endedNext]);

  // Subtitles: fetch addon tracks, convert SRT→VTT, attach as Blob <track>s.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !current) return;
    let cancelled = false;
    const created: SubTrack[] = [];
    void (async () => {
      const subs = await aggregateSubtitles(current.metaType ?? 'movie', current.videoId).catch(
        () => [],
      );
      if (cancelled || subs.length === 0) return;
      for (const sub of subs.slice(0, 12)) {
        try {
          const res = await fetch(sub.url);
          if (!res.ok) continue;
          const text = await res.text();
          const vtt = srtToVtt(text);
          const label = sub.lang ?? 'Subtitle';
          if (!vtt) {
            created.push({ label, lang: sub.lang ?? '', unsupported: true });
            continue;
          }
          const blobUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
          const el = document.createElement('track');
          el.kind = 'subtitles';
          el.label = label;
          el.srclang = (sub.lang ?? '').slice(0, 8) || 'und';
          el.src = blobUrl;
          video.appendChild(el);
          created.push({ label, lang: sub.lang ?? '', blobUrl, element: el });
        } catch {
          /* subtitle failed — other tracks/streams still work */
        }
      }
      if (!cancelled) setTracks(created);
    })();
    return () => {
      cancelled = true;
      for (const t of created) {
        t.element?.remove();
        if (t.blobUrl) URL.revokeObjectURL(t.blobUrl);
      }
      setTracks([]);
      setActiveTrack(-1);
    };
  }, [current]);

  // Keyboard shortcuts (desktop).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const video = videoRef.current;
      if (!video) return;
      if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowRight') {
        video.currentTime = Math.min(video.duration || 0, video.currentTime + 10);
        flashSeek('+10s');
      } else if (e.key === 'ArrowLeft') {
        video.currentTime = Math.max(0, video.currentTime - 10);
        flashSeek('−10s');
      } else if (e.key.toLowerCase() === 'f') {
        toggleFullscreen();
      } else if (e.key.toLowerCase() === 'm') {
        video.muted = !video.muted;
        setMuted(video.muted);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flashSeek]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    pokeChrome();
    if (video.paused) {
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, [pokeChrome]);

  const toggleFullscreen = useCallback(() => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container || !video) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
      return;
    }
    const request = container.requestFullscreen?.() ?? Promise.reject(new Error('no fs'));
    request
      .then(() => {
        const orientation = screen.orientation as ScreenOrientation & {
          lock?: (o: string) => Promise<void>;
        };
        orientation?.lock?.('landscape')?.catch(() => undefined);
      })
      .catch(() => {
        // iPhone Safari: only the <video> element can go fullscreen.
        const webkitVideo = video as HTMLVideoElement & {
          webkitEnterFullscreen?: () => void;
        };
        webkitVideo.webkitEnterFullscreen?.();
      });
  }, []);

  const togglePip = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled) {
        await video.requestPictureInPicture();
      }
    } catch {
      /* PiP unavailable — ignore */
    }
  }, []);

  const selectTrack = (index: number) => {
    const video = videoRef.current;
    if (!video) return;
    setActiveTrack(index);
    setShowSubtitles(false);
    Array.from(video.textTracks).forEach((track, i) => {
      // addon tracks were appended after any native tracks; match by order of created list from the end
      track.mode = 'disabled';
      void i;
    });
    const target = index >= 0 ? tracks[index] : undefined;
    if (target?.element) {
      // find the TextTrack backing our <track> element (same index in list order)
      const all = Array.from(video.textTracks);
      const pos = all.findIndex((t) => t.label === target.label && t.language === target.element?.srclang);
      if (pos >= 0) all[pos].mode = 'showing';
    }
  };

  if (!initial) {
    return (
      <main className="flex min-h-[100dvh] flex-col items-center justify-center px-6 text-center">
        <p className="text-lg font-semibold">Nothing to play</p>
        <p className="mt-2 max-w-sm text-sm leading-snug text-zinc-400">
          Pick a stream from a title's page and it will play here.
        </p>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="mt-5 inline-flex min-h-[48px] items-center rounded-full bg-white px-6 text-sm font-semibold text-black"
        >
          Go home
        </button>
      </main>
    );
  }

  const rate = RATES[rateIndex % RATES.length];

  return (
    <main className="bg-black text-white">
      <div
        ref={containerRef}
        className="relative h-[100dvh] w-full overflow-hidden bg-black"
        style={{ touchAction: 'manipulation' }}
        onPointerMove={pokeChrome}
        onPointerDown={pokeChrome}
      >
        <video
          ref={videoRef}
          className="h-full w-full"
          playsInline
          preload="metadata"
          onClick={togglePlay}
        />

        {/* Tap zones: double-tap sides seek ±10s */}
        <div className="absolute inset-0 flex">
          <button
            type="button"
            aria-label="Back 10 seconds"
            className="h-full w-1/3"
            onDoubleClick={() => {
              const v = videoRef.current;
              if (v) {
                v.currentTime = Math.max(0, v.currentTime - 10);
                flashSeek('−10s');
              }
            }}
          />
          <button
            type="button"
            aria-label={playing ? 'Pause' : 'Play'}
            className="flex h-full w-1/3 items-center justify-center"
            onClick={togglePlay}
          >
            {!playing && ready && !error ? (
              <span className="flex h-16 w-16 items-center justify-center rounded-full bg-black/50 text-2xl backdrop-blur">▶</span>
            ) : null}
          </button>
          <button
            type="button"
            aria-label="Forward 10 seconds"
            className="h-full w-1/3"
            onDoubleClick={() => {
              const v = videoRef.current;
              if (v) {
                v.currentTime = Math.min(v.duration || 0, v.currentTime + 10);
                flashSeek('+10s');
              }
            }}
          />
        </div>

        {seekFlash && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="rounded-full bg-black/60 px-4 py-2 text-sm font-semibold">{seekFlash}</span>
          </div>
        )}

        {!ready && !error && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="h-10 w-10 animate-spin rounded-full border-2 border-white/25 border-t-white" aria-label="Loading" />
          </div>
        )}

        {error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/70 px-6 text-center">
            <p className="font-semibold">This stream couldn't play</p>
            <p className="mt-2 max-w-sm text-sm leading-snug text-zinc-300">{error}</p>
            <div className="mt-5 flex gap-3">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setReloadNonce((n) => n + 1);
                }}
                className="inline-flex min-h-[48px] items-center rounded-full bg-white px-5 text-sm font-semibold text-black"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => {
                  saveProgress();
                  if (current?.metaId && current.metaType) {
                    navigate(metaPath(current.metaType, current.metaId));
                  } else {
                    navigate('/');
                  }
                }}
                className="inline-flex min-h-[48px] items-center rounded-full bg-zinc-800 px-5 text-sm font-medium ring-1 ring-white/15"
              >
                Choose another stream
              </button>
            </div>
          </div>
        )}

        {/* Next-episode overlay */}
        {endedNext && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/70 px-6 text-center">
            <p className="text-sm text-zinc-300">Up next</p>
            <p className="mt-1 max-w-md text-lg font-semibold leading-snug">{endedNext.title}</p>
            <div className="mt-5 flex gap-3">
              <button
                type="button"
                onClick={() => {
                  setCurrent(endedNext);
                  setEndedNext(null);
                  setCountdown(null);
                }}
                className="inline-flex min-h-[52px] items-center rounded-full bg-white px-6 text-sm font-semibold text-black"
              >
                Play next{countdown !== null ? ` (${countdown})` : ''}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEndedNext(null);
                  setCountdown(null);
                }}
                className="inline-flex min-h-[52px] items-center rounded-full bg-zinc-800 px-6 text-sm font-medium ring-1 ring-white/15"
              >
                Done
              </button>
            </div>
          </div>
        )}

        {/* Chrome */}
        <div
          className={`absolute inset-x-0 top-0 bg-gradient-to-b from-black/70 to-transparent transition-opacity duration-200 ${
            chrome || !playing ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
          <div className="pt-safe flex items-center gap-2 px-2 py-2">
            <button
              type="button"
              aria-label="Back"
              onClick={() => {
                saveProgress();
                if (current?.metaId && current.metaType) {
                  navigate(metaPath(current.metaType, current.metaId));
                } else {
                  navigate('/');
                }
              }}
              className="inline-flex h-[44px] w-[44px] items-center justify-center rounded-full text-2xl active:bg-white/10"
            >
              ‹
            </button>
            <p className="min-w-0 flex-1 truncate text-base font-semibold">{current?.title}</p>
          </div>
        </div>

        <div
          className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent transition-opacity duration-200 ${
            chrome || !playing ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
          <div className="pb-safe px-4 pb-3 pt-8">
            <div className="flex items-center gap-3 text-xs text-zinc-200">
              <span>{fmt(time)}</span>
              <input
                type="range"
                aria-label="Seek"
                min={0}
                max={duration || 0}
                step={0.1}
                value={time}
                onChange={(e) => {
                  const v = videoRef.current;
                  if (!v) return;
                  const next = Number(e.target.value);
                  v.currentTime = next;
                  setTime(next);
                }}
                className="h-[44px] flex-1 accent-white"
              />
              <span>{fmt(duration)}</span>
            </div>
            <div className="mt-1 flex items-center gap-1">
              <button type="button" aria-label={playing ? 'Pause' : 'Play'} onClick={togglePlay} className="inline-flex h-[44px] w-[44px] items-center justify-center rounded-full text-lg active:bg-white/10">
                {playing ? '❚❚' : '▶'}
              </button>
              <button
                type="button"
                aria-label="Back 10 seconds"
                onClick={() => {
                  const v = videoRef.current;
                  if (v) v.currentTime = Math.max(0, v.currentTime - 10);
                }}
                className="inline-flex h-[44px] min-w-[52px] items-center justify-center rounded-full text-xs font-semibold active:bg-white/10"
              >
                −10s
              </button>
              <button
                type="button"
                aria-label="Forward 10 seconds"
                onClick={() => {
                  const v = videoRef.current;
                  if (v) v.currentTime = Math.min(v.duration || 0, v.currentTime + 10);
                }}
                className="inline-flex h-[44px] min-w-[52px] items-center justify-center rounded-full text-xs font-semibold active:bg-white/10"
              >
                +10s
              </button>
              <button
                type="button"
                aria-label={muted ? 'Unmute' : 'Mute'}
                onClick={() => {
                  const v = videoRef.current;
                  if (!v) return;
                  v.muted = !v.muted;
                  setMuted(v.muted);
                }}
                className="inline-flex h-[44px] w-[44px] items-center justify-center rounded-full active:bg-white/10"
              >
                {muted ? '🔇' : '🔊'}
              </button>
              <span className="flex-1" />
              {tracks.length > 0 && (
                <button
                  type="button"
                  aria-label="Subtitles"
                  aria-pressed={activeTrack >= 0}
                  onClick={() => setShowSubtitles((s) => !s)}
                  className="inline-flex h-[44px] min-w-[52px] items-center justify-center rounded-full px-2 text-xs font-bold active:bg-white/10"
                >
                  CC
                </button>
              )}
              <button
                type="button"
                aria-label={`Playback speed ${rate}x`}
                onClick={() => {
                  const nextIndex = (rateIndex + 1) % RATES.length;
                  setRateIndex(nextIndex);
                  if (videoRef.current) videoRef.current.playbackRate = RATES[nextIndex];
                }}
                className="inline-flex h-[44px] min-w-[52px] items-center justify-center rounded-full text-xs font-semibold active:bg-white/10"
              >
                {rate}×
              </button>
              {typeof document !== 'undefined' && 'pictureInPictureEnabled' in document && (
                <button type="button" aria-label="Picture in picture" onClick={() => void togglePip()} className="hidden h-[44px] w-[44px] items-center justify-center rounded-full text-sm active:bg-white/10 sm:inline-flex">
                  ⧉
                </button>
              )}
              <button type="button" aria-label="Fullscreen" onClick={toggleFullscreen} className="inline-flex h-[44px] w-[44px] items-center justify-center rounded-full text-lg active:bg-white/10">
                ⛶
              </button>
            </div>
          </div>
        </div>

        {/* Subtitle picker sheet */}
        {showSubtitles && (
          <div className="absolute inset-x-0 bottom-0 z-10">
            <div className="pb-safe rounded-t-3xl bg-zinc-950/95 px-4 pb-5 pt-3 ring-1 ring-white/10 backdrop-blur">
              <p className="text-base font-semibold">Subtitles</p>
              <ul className="mt-2" role="radiogroup" aria-label="Subtitle track">
                <li>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={activeTrack === -1}
                    onClick={() => selectTrack(-1)}
                    className="flex min-h-[48px] w-full items-center justify-between text-left text-[15px]"
                  >
                    Off {activeTrack === -1 && <span>✓</span>}
                  </button>
                </li>
                {tracks.map((track, i) => (
                  <li key={`${track.label}-${i}`}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={activeTrack === i}
                      disabled={track.unsupported}
                      onClick={() => selectTrack(i)}
                      className="flex min-h-[48px] w-full items-center justify-between text-left text-[15px] disabled:opacity-40"
                    >
                      <span>
                        {track.label}
                        {track.unsupported && (
                          <span className="ml-2 text-xs text-zinc-400">format not supported in browser</span>
                        )}
                      </span>
                      {activeTrack === i && <span>✓</span>}
                    </button>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-zinc-500">
                Audio stays on the stream's built-in track when the addon provides one.
              </p>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
