import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type RefObject,
} from 'react';
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ExternalLink,
  Layers,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Subtitles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  attachPlayer,
  buildExternalPlayerUrls,
  type PlayerAudioTrack,
  type PlayerHandle,
  type PlayerLevel,
} from '../lib/player';
import {
  getProgress,
  recordHistory,
  removeProgress,
  setProgress,
} from '../lib/library-store';
import { getPendingPlay, metaPath, navigate, type PlayRequest } from '../lib/nav';
import {
  aggregateStreams,
  aggregateSubtitles,
  type EnrichedStream,
} from '../lib/streams';

interface AddonSubTrack {
  id: string;
  label: string;
  lang: string;
  blobUrl?: string;
  element?: HTMLTrackElement;
  unsupported?: boolean;
}

interface MergedSubTrack {
  id: string;
  label: string;
  lang: string;
  source: 'addon' | 'embedded';
  unsupported?: boolean;
  textTrack?: TextTrack;
}

type SheetKind = 'subtitles' | 'quality' | 'sources' | null;
type TapSide = 'left' | 'center' | 'right';

function srtToVtt(text: string): string | null {
  if (text.includes('[Script Info]')) return null;
  const hasVtt = text.trimStart().startsWith('WEBVTT');
  return hasVtt
    ? text
    : `WEBVTT\n\n${text.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')}`;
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

const RATES = [0.5, 1, 1.25, 1.5, 2];

interface SeekSignal {
  position: number;
  nonce: number;
  resetDuration?: boolean;
}

interface SeekBarProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  seekSignal: SeekSignal;
  onScrubStart: () => void;
  visible: boolean;
}

/* Isolated seek bar: owns time/duration state so the ~4x/s timeupdate
   events re-render only this small subtree, throttled to ~250ms, instead
   of the whole player. Explicit seeks arrive via seekSignal (user-paced,
   negligible) and scrubbing suppresses incoming updates locally. */
const SeekBar = memo(function SeekBar({
  videoRef,
  seekSignal,
  onScrubStart,
  visible,
}: SeekBarProps) {
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const lastFlushRef = useRef(0);
  const trailingRef = useRef<number | null>(null);
  const scrubbingRef = useRef(false);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;

    const clearTrailing = () => {
      if (trailingRef.current) {
        window.clearTimeout(trailingRef.current);
        trailingRef.current = null;
      }
    };
    const flush = () => {
      clearTrailing();
      lastFlushRef.current = Date.now();
      if (Number.isFinite(video.duration) && video.duration > 0) setDuration(video.duration);
      setTime(Number.isFinite(video.currentTime) ? video.currentTime : 0);
    };
    const onTimeUpdate = () => {
      // Chrome hidden is the steady playback state: skip renders entirely
      // and resync from the element when it becomes visible again.
      if (cancelled || scrubbingRef.current || !visibleRef.current) return;
      const elapsed = Date.now() - lastFlushRef.current;
      if (elapsed >= 250) {
        flush();
      } else if (!trailingRef.current) {
        trailingRef.current = window.setTimeout(() => {
          trailingRef.current = null;
          if (!cancelled && !scrubbingRef.current && visibleRef.current) flush();
        }, 250 - elapsed);
      }
    };
    const onMeta = () => {
      if (cancelled) return;
      if (Number.isFinite(video.duration) && video.duration > 0) setDuration(video.duration);
      setTime(Number.isFinite(video.currentTime) ? video.currentTime : 0);
    };

    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('loadedmetadata', onMeta);
    video.addEventListener('durationchange', onMeta);
    onMeta();

    return () => {
      cancelled = true;
      clearTrailing();
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('loadedmetadata', onMeta);
      video.removeEventListener('durationchange', onMeta);
    };
  }, [videoRef]);

  useEffect(() => {
    if (seekSignal.nonce === 0) return;
    if (trailingRef.current) {
      window.clearTimeout(trailingRef.current);
      trailingRef.current = null;
    }
    lastFlushRef.current = Date.now();
    setTime(seekSignal.position);
    if (seekSignal.resetDuration) {
      setDuration(0);
    } else {
      const video = videoRef.current;
      if (video && Number.isFinite(video.duration) && video.duration > 0) {
        setDuration(video.duration);
      }
    }
  }, [seekSignal, videoRef]);

  useEffect(() => {
    if (!visible) return;
    const video = videoRef.current;
    if (!video) return;
    if (trailingRef.current) {
      window.clearTimeout(trailingRef.current);
      trailingRef.current = null;
    }
    lastFlushRef.current = Date.now();
    setTime(Number.isFinite(video.currentTime) ? video.currentTime : 0);
    if (Number.isFinite(video.duration) && video.duration > 0) setDuration(video.duration);
  }, [visible, videoRef]);

  const endScrub = useCallback(() => {
    scrubbingRef.current = false;
    const video = videoRef.current;
    if (!video) return;
    if (trailingRef.current) {
      window.clearTimeout(trailingRef.current);
      trailingRef.current = null;
    }
    lastFlushRef.current = Date.now();
    setTime(Number.isFinite(video.currentTime) ? video.currentTime : 0);
    if (Number.isFinite(video.duration) && video.duration > 0) setDuration(video.duration);
  }, [videoRef]);

  const handlePointerDown = () => {
    scrubbingRef.current = true;
    onScrubStart();
    window.addEventListener('pointerup', endScrub, { once: true });
    window.addEventListener('pointercancel', endScrub, { once: true });
  };

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const video = videoRef.current;
    if (!video) return;
    onScrubStart();
    const next = Number(e.target.value);
    video.currentTime = next;
    lastFlushRef.current = Date.now();
    setTime(next);
    if (Number.isFinite(video.duration) && video.duration > 0) setDuration(video.duration);
  };

  const progressPct = duration > 0 ? Math.min(100, Math.max(0, (time / duration) * 100)) : 0;

  return (
    <div className="flex items-center gap-3 text-xs font-medium tabular-nums text-zinc-200">
      <span className="w-11 text-right">{fmt(time)}</span>
      <input
        type="range"
        aria-label="Seek"
        min={0}
        max={duration || 0}
        step={0.1}
        value={time}
        onChange={handleChange}
        onPointerDown={handlePointerDown}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
        onBlur={endScrub}
        style={{
          background: `linear-gradient(to right, var(--color-accent) ${progressPct}%, rgb(255 255 255 / 0.22) ${progressPct}%)`,
        }}
        className="nuvio-range h-1 flex-1 rounded-full"
      />
      <span className="w-11">{fmt(duration)}</span>
    </div>
  );
});

function sameLevels(a: PlayerLevel[], b: PlayerLevel[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (lvl, i) =>
        lvl.index === b[i].index &&
        lvl.label === b[i].label &&
        lvl.height === b[i].height &&
        lvl.bitrate === b[i].bitrate,
    )
  );
}

function sameAudioTracks(a: PlayerAudioTrack[], b: PlayerAudioTrack[]): boolean {
  return (
    a.length === b.length &&
    a.every((track, i) => track.index === b[i].index && track.label === b[i].label && track.lang === b[i].lang)
  );
}

function prefersReducedData(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }
  ).connection;
  return Boolean(
    conn?.saveData || conn?.effectiveType === 'slow-2g' || conn?.effectiveType === '2g',
  );
}

interface NextResolvedEntry {
  videoId: string;
  promise: Promise<PlayRequest | null>;
  resolved: PlayRequest | null;
}

export default function PlayerScreen() {
  const initial = getPendingPlay();
  const [current, setCurrent] = useState<PlayRequest | null>(initial);
  const [error, setError] = useState<string | null>(null);
  const [buffering, setBuffering] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [seekSignal, setSeekSignal] = useState<SeekSignal>({ position: 0, nonce: 0 });
  const [chrome, setChrome] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [levels, setLevels] = useState<PlayerLevel[]>([]);
  const [activeLevel, setActiveLevel] = useState<number>(-1);
  const [audioTracks, setAudioTracks] = useState<PlayerAudioTrack[]>([]);
  const [activeAudio, setActiveAudio] = useState<number>(0);

  const [addonTracks, setAddonTracks] = useState<AddonSubTrack[]>([]);
  const [nativeTracks, setNativeTracks] = useState<MergedSubTrack[]>([]);
  const [activeSubId, setActiveSubId] = useState<string | null>(null);

  const [activeSheet, setActiveSheet] = useState<SheetKind>(null);
  const [sources, setSources] = useState<EnrichedStream[] | null>(null);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesError, setSourcesError] = useState<string | null>(null);

  const [reloadNonce, setReloadNonce] = useState(0);
  const [fallbackStatus, setFallbackStatus] = useState<string | null>(null);
  const [endedNext, setEndedNext] = useState<PlayRequest | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [seekFlash, setSeekFlash] = useState<{ side: 'left' | 'right'; label: string } | null>(null);
  const [nextPreloadUrl, setNextPreloadUrl] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerHandleRef = useRef<PlayerHandle | null>(null);
  const hideTimer = useRef<number | null>(null);
  const flashTimer = useRef<number | null>(null);
  const singleTapTimer = useRef<number | null>(null);
  const lastTapRef = useRef<{ time: number; side: TapSide }>({ time: 0, side: 'center' });
  const pendingResumeRef = useRef<number | null>(null);
  const currentRef = useRef<PlayRequest | null>(initial);
  currentRef.current = current;
  const activeSheetRef = useRef<SheetKind>(null);
  activeSheetRef.current = activeSheet;
  const playbackRateRef = useRef(1);
  const lastPokeRef = useRef(0);
  const seekNonceRef = useRef(0);
  const lastSavedRef = useRef<{ videoId: string; position: number; duration: number } | null>(null);
  const attemptedUrlsRef = useRef<Set<string>>(new Set(initial?.url ? [initial.url] : []));
  const activeVideoIdRef = useRef<string | null>(initial?.videoId ?? null);
  const expectedFailoverUrlRef = useRef<string | null>(null);
  const failoverLockRef = useRef(false);
  const nextResolvedRef = useRef<NextResolvedEntry | null>(null);
  const nextPreloadUrlRef = useRef<string | null>(null);

  const bumpSeekSignal = useCallback((position: number, resetDuration = false) => {
    seekNonceRef.current += 1;
    setSeekSignal({ position, nonce: seekNonceRef.current, resetDuration });
  }, []);

  const clearHideTimer = useCallback(() => {
    if (hideTimer.current) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  }, []);

  const pokeChrome = useCallback(() => {
    setChrome(true);
    // Pointer-move can fire many times per second; resetting the hide
    // timer on every event is churn. Throttle rescheduling to 400ms -
    // chrome stays visible while the pointer keeps moving.
    const now = Date.now();
    if (hideTimer.current && now - lastPokeRef.current < 400) return;
    lastPokeRef.current = now;
    clearHideTimer();
    hideTimer.current = window.setTimeout(() => {
      const v = videoRef.current;
      if (v && !v.paused) setChrome(false);
    }, 3200);
  }, [clearHideTimer]);

  const hideChrome = useCallback(() => {
    clearHideTimer();
    setChrome(false);
  }, [clearHideTimer]);

  const flashSeek = useCallback((side: 'left' | 'right', label: string) => {
    setSeekFlash({ side, label });
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setSeekFlash(null), 650);
  }, []);

  useEffect(
    () => () => {
      clearHideTimer();
      if (flashTimer.current) window.clearTimeout(flashTimer.current);
      if (singleTapTimer.current) window.clearTimeout(singleTapTimer.current);
    },
    [clearHideTimer],
  );

  const saveProgress = useCallback((targetReq?: PlayRequest) => {
    const video = videoRef.current;
    const req = targetReq ?? currentRef.current;
    if (!video || !req || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const position = video.currentTime;
    const duration = video.duration;
    // setProgress stringifies and writes the whole library; skip when the
    // position has not meaningfully moved (paused repeats, teardown calls).
    const last = lastSavedRef.current;
    if (
      last &&
      last.videoId === req.videoId &&
      Math.abs(last.position - position) < 0.5 &&
      Math.abs(last.duration - duration) < 1
    ) {
      return;
    }
    const fraction = position / duration;
    if (fraction >= 0.95) {
      removeProgress(req.videoId);
      lastSavedRef.current = { videoId: req.videoId, position, duration };
      return;
    }
    lastSavedRef.current = { videoId: req.videoId, position, duration };
    setProgress(req.videoId, position, duration, {
      title: req.title,
      poster: req.poster,
      type: req.metaType,
      year: req.year,
      metaId: req.metaId,
      season: req.season,
      episode: req.episode,
    });
  }, []);

  const navigateBack = useCallback(() => {
    saveProgress();
    const req = currentRef.current;
    if (req?.metaId && req.metaType) {
      navigate(metaPath(req.metaType, req.metaId));
    } else {
      navigate('/');
    }
  }, [saveProgress]);

  // Resolve the next episode URL once (addon JSON only, no media bytes) and
  // cache the promise/result so the ended transition reuses it instead of
  // re-querying addons. Prefetch is gated by maybePrefetchNext; the ended
  // handler calls this directly as the fallback when nothing was prefetched.
  const resolveNextEpisode = useCallback((req: PlayRequest): Promise<PlayRequest | null> => {
    const next = req.next;
    if (!next) return Promise.resolve(null);
    const existing = nextResolvedRef.current;
    if (existing && existing.videoId === next.videoId) return existing.promise;
    const entry: NextResolvedEntry = {
      videoId: next.videoId,
      promise: Promise.resolve(null),
      resolved: null,
    };
    const promise = (async (): Promise<PlayRequest | null> => {
      try {
        const { streams } = await aggregateStreams(next.type, next.videoId);
        const first = streams.find((s) => s.playable && s.url);
        if (!first?.url) return null;
        return {
          url: first.url,
          title: next.title,
          videoId: next.videoId,
          metaId: next.metaId,
          metaType: next.type,
          season: next.season,
          episode: next.episode,
          poster: req.poster,
          year: req.year,
          addonManifestUrl: first.addonManifestUrl,
          fallbackUrls: first.fallbackUrls,
        };
      } catch {
        return null;
      }
    })();
    entry.promise = promise;
    nextResolvedRef.current = entry;
    void promise.then((resolved) => {
      entry.resolved = resolved;
      // Do not cache failures: the ended handler may retry once, fresh.
      if (!resolved && nextResolvedRef.current === entry) nextResolvedRef.current = null;
    });
    return promise;
  }, []);

  // Called from the periodic tick (reads refs, no render): near the end of
  // an episode, resolve the next URL early, and under 90s remaining add a
  // metadata-only preload hint for it. Skipped entirely on data-saver or
  // slow-2g/2g; never downloads media ahead of the transition.
  const maybePrefetchNext = useCallback(() => {
    const video = videoRef.current;
    const req = currentRef.current;
    if (!video || !req?.next) return;
    if (prefersReducedData()) return;
    if (!Number.isFinite(video.duration) || video.duration <= 0) return;
    const remaining = video.duration - video.currentTime;
    if (remaining > 300) return;
    const resolved = resolveNextEpisode(req);
    if (remaining >= 90) return;
    void resolved.then((nextReq) => {
      if (!nextReq?.url) return;
      if (currentRef.current?.next?.videoId !== nextReq.videoId) return;
      if (nextPreloadUrlRef.current === nextReq.url) return;
      nextPreloadUrlRef.current = nextReq.url;
      setNextPreloadUrl(nextReq.url);
    });
  }, [resolveNextEpisode]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    pokeChrome();
    if (video.paused) {
      setBuffering(true);
      video
        .play()
        .then(() => {
          setBuffering(false);
        })
        .catch((err: unknown) => {
          setBuffering(false);
          setPlaying(false);
          if (
            err instanceof DOMException &&
            (err.name === 'NotAllowedError' || err.name === 'AbortError')
          ) {
            return;
          }
          const msg =
            err instanceof Error && err.message
              ? err.message
              : 'Playback could not start. Try another source or open in an external player.';
          setError(msg);
        });
    } else {
      setBuffering(false);
      video.pause();
    }
  }, [pokeChrome]);

  const seekBy = useCallback(
    (delta: number) => {
      const video = videoRef.current;
      if (!video) return;
      const max = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
      const next = Math.max(0, Math.min(max, video.currentTime + delta));
      video.currentTime = next;
      bumpSeekSignal(next);
      flashSeek(delta < 0 ? 'left' : 'right', delta < 0 ? '-10s' : '+10s');
    },
    [bumpSeekSignal, flashSeek],
  );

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

  // Track fullscreen changes.
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Attach the stream.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !current) return;
    // Failover bookkeeping: a URL announced by onError keeps the attempted
    // chain; anything else (new episode, manual retry, source switch)
    // starts a fresh chain from this URL. The chain only moves forward
    // through candidates and each URL is tried at most once, so failover
    // can never loop.
    const isFailover = expectedFailoverUrlRef.current === current.url;
    const videoChanged = activeVideoIdRef.current !== current.videoId;
    if (isFailover) {
      expectedFailoverUrlRef.current = null;
      attemptedUrlsRef.current.add(current.url);
    } else {
      activeVideoIdRef.current = current.videoId;
      attemptedUrlsRef.current = new Set([current.url]);
      expectedFailoverUrlRef.current = null;
    }
    failoverLockRef.current = false;
    setError(null);
    // Keep the spinner up across a failover swap instead of flashing the
    // dead frame while the backup source attaches.
    // Spinner from attach time: torrent metadata waits (the longest phase)
    // produce no other UI signal before the first frame.
    setBuffering(true);
    setEndedNext(null);
    setCountdown(null);
    setLevels([]);
    setActiveLevel(-1);
    setAudioTracks([]);
    setActiveAudio(0);
    if (videoChanged) {
      nextPreloadUrlRef.current = null;
      setNextPreloadUrl(null);
    }
    bumpSeekSignal(0, true);

    const resume = getProgress(current.videoId);
    pendingResumeRef.current =
      resume && resume.position > 5 && resume.duration > 0 && resume.position / resume.duration < 0.95
        ? resume.position
        : null;

    let stallTimer: number | null = null;
    const handleAttachError = (message: string) => {
        // Duplicate error events before teardown must not advance twice.
        if (failoverLockRef.current) return;
        const candidates = current.fallbackUrls ?? [];
        const currentIdx = candidates.indexOf(current.url);
        const startIdx = currentIdx >= 0 ? currentIdx + 1 : 0;
        let nextUrl: string | undefined;
        let nextIdx = -1;
        for (let i = startIdx; i < candidates.length; i += 1) {
          const candidate = candidates[i];
          if (candidate && candidate !== current.url && !attemptedUrlsRef.current.has(candidate)) {
            nextUrl = candidate;
            nextIdx = i;
            break;
          }
        }
        if (nextUrl && nextIdx >= 0) {
          failoverLockRef.current = true;
          attemptedUrlsRef.current.add(nextUrl);
          expectedFailoverUrlRef.current = nextUrl;
          setFallbackStatus(`Trying backup server (${nextIdx + 1}/${candidates.length})...`);
          setError(null);
          // Spinner and status appear on the first error, while the
          // backup attaches, instead of waiting for a waiting event.
          setBuffering(true);
          setCurrent({ ...current, url: nextUrl });
          return;
        }
        setFallbackStatus(null);
        setBuffering(false);
        setError(message);
    };

    const handle = attachPlayer(video, current.url, {
      onError: handleAttachError,
      onLevels: (nextLevels) =>
        setLevels((prev) => (sameLevels(prev, nextLevels) ? prev : nextLevels)),
      onAudioTracks: (nextAudio) =>
        setAudioTracks((prev) => (sameAudioTracks(prev, nextAudio) ? prev : nextAudio)),
    });
    playerHandleRef.current = handle;

    const tryResumeSeek = (clearAfter: boolean) => {
      const target = pendingResumeRef.current;
      if (target === null) return;
      try {
        if (Math.abs(video.currentTime - target) > 2) {
          video.currentTime = target;
          bumpSeekSignal(target);
        }
        if (clearAfter || Math.abs(video.currentTime - target) <= 2) {
          pendingResumeRef.current = null;
        }
      } catch {
        /* iOS Safari may throw before canplay; retry on canplay */
      }
    };

    const onLoaded = () => {
      video.playbackRate = playbackRateRef.current;
      tryResumeSeek(false);
      video.play().catch(() => undefined);
    };

    const onCanPlay = () => {
      if (stallTimer !== null) window.clearTimeout(stallTimer);
      setBuffering(false);
      tryResumeSeek(true);
    };

    const onWaiting = () => setBuffering(true);
    const onPlaying = () => {
      setBuffering(false);
      setFallbackStatus(null);
      setPlaying(true);
    };

    const onPlay = () => setPlaying(true);
    const onPause = () => {
      setBuffering(false);
      setPlaying(false);
      saveProgress(current);
    };

    const onEnded = async () => {
      saveProgress(current);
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
        nextPreloadUrlRef.current = null;
        setNextPreloadUrl(null);
        // Reuses the prefetched resolution when available; otherwise
        // resolves now, exactly as before.
        const nextReq = await resolveNextEpisode(req);
        if (nextReq) {
          setEndedNext(nextReq);
          setCountdown(10);
        }
      }
    };

    video.addEventListener('loadedmetadata', onLoaded);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onEnded);

    // Stall watchdog: a dead torrent can wait out the guest's full metadata
    // timeout without ever firing a video error. When a backup server URL
    // exists, fail over after 15s without a first frame instead of waiting
    // it out; with no backup, keep waiting (metadata may still arrive).
    const hasBackup = (current.fallbackUrls ?? []).some(
      (u) => u && u !== current.url && !attemptedUrlsRef.current.has(u),
    );
    if (hasBackup) {
      stallTimer = window.setTimeout(() => {
        if (video.readyState < 3) {
          handleAttachError('Playback timed out before the first frame. Try another source.');
        }
      }, 15000);
    }

    return () => {
      if (stallTimer !== null) window.clearTimeout(stallTimer);
      // Save before destroy() clears src/duration, so teardown via any
      // path (failover, source switch, back navigation) keeps progress.
      // Snapshot the departing request: currentRef already points at the
      // incoming episode when a transition cleanup runs.
      saveProgress(current);
      playerHandleRef.current = null;
      handle.destroy();
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onEnded);
    };
  }, [bumpSeekSignal, current, reloadNonce, resolveNextEpisode, saveProgress]);

  // Periodic progress saving (15s, deduped in saveProgress) plus the same
  // tick checks whether the next episode should be prefetched. Pause,
  // pagehide, visibility loss, source switch and teardown still save
  // immediately, so the longer interval only matters on a hard crash.
  useEffect(() => {
    const tick = () => {
      saveProgress();
      maybePrefetchNext();
    };
    const interval = window.setInterval(tick, 15000);
    const onHide = () => saveProgress();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') saveProgress();
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      saveProgress();
      window.clearInterval(interval);
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [maybePrefetchNext, saveProgress]);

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
    const timer = window.setTimeout(
      () => setCountdown((c) => (c === null ? null : c - 1)),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [countdown, endedNext]);

  // Addon subtitles: fetch tracks, convert SRT->VTT, attach as Blob <track>s.
  // Deferred until playback is actually playing (or a 4s fallback for
  // blocked-autoplay starts) so subtitle fetches and conversions never
  // compete with manifest/first-segment startup. Keyed by videoId only:
  // a failover URL swap for the same episode no longer refetches and
  // re-converts every track. Fetches are aborted on cleanup.
  useEffect(() => {
    const video = videoRef.current;
    const req = current;
    if (!video || !req) return;
    let cancelled = false;
    const controller = new AbortController();
    const created: AddonSubTrack[] = [];
    let wake: (() => void) | null = null;
    let wakeTimer: number | null = null;

    const onWake = () => {
      if (wakeTimer) {
        window.clearTimeout(wakeTimer);
        wakeTimer = null;
      }
      video.removeEventListener('playing', onWake);
      const resolve = wake;
      wake = null;
      resolve?.();
    };

    void (async () => {
      const alreadyPlaying = !video.paused && video.readyState >= 2;
      if (!alreadyPlaying) {
        await new Promise<void>((resolve) => {
          wake = resolve;
          wakeTimer = window.setTimeout(onWake, 4000);
          video.addEventListener('playing', onWake, { once: true });
        });
      }
      if (cancelled) return;
      const subs = await aggregateSubtitles(req.metaType ?? 'movie', req.videoId).catch(
        () => [],
      );
      if (cancelled || subs.length === 0) return;
      for (const [idx, sub] of subs.slice(0, 12).entries()) {
        if (cancelled) break;
        try {
          const res = await fetch(sub.url, { signal: controller.signal });
          if (!res.ok || cancelled) continue;
          const text = await res.text();
          if (cancelled) break;
          const vtt = srtToVtt(text);
          const label = sub.lang ?? `Subtitle ${idx + 1}`;
          const id = `addon-${idx}`;
          if (!vtt) {
            created.push({ id, label, lang: sub.lang ?? '', unsupported: true });
            continue;
          }
          const blobUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
          const el = document.createElement('track');
          el.kind = 'subtitles';
          el.label = label;
          el.srclang = (sub.lang ?? '').slice(0, 8) || 'und';
          el.src = blobUrl;
          el.dataset.nuvioSubId = id;
          video.appendChild(el);
          created.push({ id, label, lang: sub.lang ?? '', blobUrl, element: el });
        } catch {
          if (cancelled) break;
          /* subtitle failed - other tracks/streams still work */
        }
        // Yield between tracks so conversion/blob work stays off the
        // playback/render path; the loop is sequential by design.
        await new Promise<void>((resolve) => window.setTimeout(() => resolve(), 0));
      }
      if (!cancelled) setAddonTracks(created);
    })();

    return () => {
      cancelled = true;
      controller.abort();
      if (wakeTimer) window.clearTimeout(wakeTimer);
      video.removeEventListener('playing', onWake);
      wake?.();
      wake = null;
      for (const t of created) {
        t.element?.remove();
        if (t.blobUrl) URL.revokeObjectURL(t.blobUrl);
      }
      setAddonTracks([]);
      setActiveSubId(null);
    };
    // Keyed by episode identity, not the full request object: failover
    // swaps only the URL and must not restart subtitle work.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.videoId, current?.metaType]);

  // Listen to native/HLS textTracks for embedded subtitles/captions.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const syncNativeTracks = () => {
      const addonTrackElements = new Set(
        addonTracks.map((t) => t.element).filter(Boolean) as HTMLTrackElement[],
      );
      const addonLabels = new Set(
        addonTracks.map((t) => `${t.label}::${t.element?.srclang ?? ''}`),
      );

      const embedded: MergedSubTrack[] = [];
      const list = Array.from(video.textTracks);
      list.forEach((track, idx) => {
        if (track.kind !== 'subtitles' && track.kind !== 'captions') return;
        const key = `${track.label}::${track.language}`;
        if (addonTrackElements.size > 0 && addonLabels.has(key)) return;
        embedded.push({
          id: `embedded-${idx}-${track.language || 'und'}`,
          label: track.label || track.language || `Track ${idx + 1}`,
          lang: track.language || '',
          source: 'embedded',
          textTrack: track,
        });
      });
      setNativeTracks((prev) => {
        const unchanged =
          prev.length === embedded.length &&
          prev.every(
            (track, i) =>
              track.id === embedded[i].id &&
              track.label === embedded[i].label &&
              track.lang === embedded[i].lang &&
              track.textTrack === embedded[i].textTrack,
          );
        return unchanged ? prev : embedded;
      });
    };

    syncNativeTracks();
    const list = video.textTracks;
    list.addEventListener('addtrack', syncNativeTracks);
    list.addEventListener('removetrack', syncNativeTracks);
    return () => {
      list.removeEventListener('addtrack', syncNativeTracks);
      list.removeEventListener('removetrack', syncNativeTracks);
    };
  }, [addonTracks]);

  // Keyboard shortcuts (desktop).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const video = videoRef.current;
      if (!video) return;
      if (e.key === 'Escape' && activeSheetRef.current) {
        setActiveSheet(null);
        return;
      }
      if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowRight') {
        seekBy(10);
      } else if (e.key === 'ArrowLeft') {
        seekBy(-10);
      } else if (e.key.toLowerCase() === 'f') {
        toggleFullscreen();
      } else if (e.key.toLowerCase() === 'm') {
        video.muted = !video.muted;
        setMuted(video.muted);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [seekBy, toggleFullscreen, togglePlay]);

  // Reset cached sources when videoId changes.
  useEffect(() => {
    setSources(null);
    setSourcesError(null);
  }, [current?.videoId]);

  const mergedSubtitles: MergedSubTrack[] = useMemo(() => {
    const video = videoRef.current;
    const allTextTracks = video ? Array.from(video.textTracks) : [];
    const fromAddons: MergedSubTrack[] = addonTracks.map((t) => {
      const matched = t.element
        ? allTextTracks.find(
            (tt) => tt.label === t.label && tt.language === t.element?.srclang,
          )
        : undefined;
      return {
        id: t.id,
        label: t.label,
        lang: t.lang,
        source: 'addon',
        unsupported: t.unsupported,
        textTrack: matched,
      };
    });
    return [...nativeTracks, ...fromAddons];
  }, [addonTracks, nativeTracks]);

  const selectSubtitle = useCallback(
    (sub: MergedSubTrack | null) => {
      const video = videoRef.current;
      if (!video) return;
      for (const track of Array.from(video.textTracks)) {
        track.mode = 'disabled';
      }
      if (!sub) {
        setActiveSubId(null);
        setActiveSheet(null);
        return;
      }
      if (sub.textTrack) {
        sub.textTrack.mode = 'showing';
      } else {
        const match = Array.from(video.textTracks).find(
          (tt) => tt.label === sub.label && (!sub.lang || tt.language === sub.lang),
        );
        if (match) match.mode = 'showing';
      }
      setActiveSubId(sub.id);
      setActiveSheet(null);
    },
    [],
  );

  const openSourcesSheet = useCallback(async () => {
    setActiveSheet('sources');
    const req = currentRef.current;
    if (!req || sources !== null || sourcesLoading) return;
    setSourcesLoading(true);
    setSourcesError(null);
    try {
      const res = await aggregateStreams(req.metaType ?? 'movie', req.videoId);
      setSources(res.streams.filter((s) => s.playable && s.url));
    } catch (err) {
      setSourcesError(
        err instanceof Error ? err.message : 'Could not load alternative sources.',
      );
    } finally {
      setSourcesLoading(false);
    }
  }, [sources, sourcesLoading]);

  const handleZoneTap = useCallback(
    (side: TapSide) => {
      if (activeSheet) {
        setActiveSheet(null);
        return;
      }
      const now = Date.now();
      const prev = lastTapRef.current;

      if (side !== 'center' && now - prev.time < 300 && prev.side === side) {
        if (singleTapTimer.current) {
          window.clearTimeout(singleTapTimer.current);
          singleTapTimer.current = null;
        }
        lastTapRef.current = { time: 0, side: 'center' };
        seekBy(side === 'left' ? -10 : 10);
        return;
      }

      lastTapRef.current = { time: now, side };
      if (singleTapTimer.current) window.clearTimeout(singleTapTimer.current);
      singleTapTimer.current = window.setTimeout(() => {
        singleTapTimer.current = null;
        if (chrome) hideChrome();
        else pokeChrome();
      }, 250);
    },
    [activeSheet, chrome, hideChrome, pokeChrome, seekBy],
  );

  const externalPlayerItems = useMemo(() => {
    if (!current?.url) return null;
    const urls = buildExternalPlayerUrls(current.url);
    return [
      { label: 'Outplayer', href: urls.outplayer },
      { label: 'Infuse', href: urls.infuse },
      { label: 'VLC', href: urls.vlc },
    ];
  }, [current?.url]);

  if (!initial) {
    return (
      <main className="flex min-h-[100dvh] flex-col items-center justify-center bg-[var(--color-bg)] px-6 text-center text-[var(--color-text)]">
        <p className="text-lg font-semibold">Nothing to play</p>
        <p className="mt-2 max-w-sm text-sm leading-snug text-[var(--color-dim)]">
          Pick a stream from a title's page and it will play here.
        </p>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="mt-5 inline-flex min-h-[48px] items-center rounded-full bg-[var(--color-accent)] px-6 text-sm font-semibold text-[var(--color-accent-ink)]"
        >
          Go home
        </button>
      </main>
    );
  }

  return (
    <main className="bg-black text-white select-none">
      <div
        ref={containerRef}
        className="relative h-[100dvh] w-full overflow-hidden bg-black"
        style={{ touchAction: 'manipulation' }}
        onPointerMove={() => {
          if (chrome) pokeChrome();
        }}
      >
        <video
          ref={videoRef}
          className="h-full w-full object-contain"
          playsInline
          preload="auto"
        />

        {/* Next-episode metadata preload hint only: warms DNS/TLS and the
            playlist/container metadata near the end of an episode. No
            autoplay and no media pre-download; skipped on data-saver. */}
        {nextPreloadUrl && (
          <video
            key={nextPreloadUrl}
            aria-hidden="true"
            tabIndex={-1}
            className="pointer-events-none absolute left-0 top-0 h-px w-px opacity-0"
            playsInline
            muted
            preload="metadata"
            src={nextPreloadUrl}
          />
        )}

        {/* Tap zones: single tap toggles chrome, double-tap left/right seeks ±10s */}
        <div className="absolute inset-0 flex">
          <button
            type="button"
            aria-label="Rewind 10 seconds or toggle controls"
            className="h-full w-1/3 cursor-pointer focus:outline-none"
            onClick={() => handleZoneTap('left')}
          />
          <button
            type="button"
            aria-label="Toggle controls"
            className="h-full w-1/3 cursor-pointer focus:outline-none"
            onClick={() => handleZoneTap('center')}
          />
          <button
            type="button"
            aria-label="Forward 10 seconds or toggle controls"
            className="h-full w-1/3 cursor-pointer focus:outline-none"
            onClick={() => handleZoneTap('right')}
          />
        </div>

        {/* Double-tap seek flash */}
        {seekFlash && (
          <div
            className={`pointer-events-none absolute inset-y-0 flex items-center ${
              seekFlash.side === 'left' ? 'left-8' : 'right-8'
            }`}
          >
            <div className="nuvio-glass flex items-center gap-2 rounded-full border border-white/15 px-4 py-2.5 text-sm font-semibold text-white shadow-lg">
              {seekFlash.side === 'left' ? (
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
              ) : (
                <RotateCw className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{seekFlash.label}</span>
            </div>
          </div>
        )}

        {/* Loading spinner */}
        {buffering && !error && !endedNext && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3">
            <div
              className="h-10 w-10 animate-spin rounded-full border-2 border-white/25 border-t-[var(--color-accent)]"
              aria-label="Loading stream"
            />
            {fallbackStatus && (
              <span className="nuvio-glass rounded-full border border-white/15 px-3.5 py-1.5 text-xs font-medium text-white">
                {fallbackStatus}
              </span>
            )}
          </div>
        )}

        {/* Center Nuvio transport overlay */}
        {!error && !endedNext && !activeSheet && (chrome || !playing) && !buffering && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-7 sm:gap-10">
            <button
              type="button"
              aria-label="Back 10 seconds"
              onClick={(e) => {
                e.stopPropagation();
                pokeChrome();
                seekBy(-10);
              }}
              className="nuvio-glass pointer-events-auto flex h-12 w-12 items-center justify-center rounded-full border border-white/15 text-white transition active:scale-95"
            >
              <RotateCcw className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={playing ? 'Pause' : 'Play'}
              onClick={(e) => {
                e.stopPropagation();
                togglePlay();
              }}
              className="pointer-events-auto flex h-16 w-16 items-center justify-center rounded-full bg-[var(--color-accent)] text-[var(--color-accent-ink)] shadow-xl transition active:scale-95"
            >
              {playing ? (
                <Pause className="h-7 w-7 fill-current" aria-hidden="true" />
              ) : (
                <Play className="h-7 w-7 translate-x-0.5 fill-current" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              aria-label="Forward 10 seconds"
              onClick={(e) => {
                e.stopPropagation();
                pokeChrome();
                seekBy(10);
              }}
              className="nuvio-glass pointer-events-auto flex h-12 w-12 items-center justify-center rounded-full border border-white/15 text-white transition active:scale-95"
            >
              <RotateCw className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Error overlay */}
        {error && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-black/80 px-6 text-center backdrop-blur-sm">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-white/10 text-[var(--color-error)]">
              <AlertCircle className="h-6 w-6" aria-hidden="true" />
            </div>
            <p className="mt-3 text-base font-semibold">This stream could not play</p>
            <p className="mt-1.5 max-w-sm text-sm leading-snug text-zinc-300">{error}</p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setReloadNonce((n) => n + 1);
                }}
                className="inline-flex min-h-[46px] items-center gap-2 rounded-full bg-[var(--color-accent)] px-5 text-sm font-semibold text-[var(--color-accent-ink)]"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                Try again
              </button>
              <button
                type="button"
                onClick={() => void openSourcesSheet()}
                className="inline-flex min-h-[46px] items-center gap-2 rounded-full bg-white/10 px-5 text-sm font-medium text-white ring-1 ring-white/15"
              >
                <Layers className="h-4 w-4" aria-hidden="true" />
                Switch source
              </button>
              <button
                type="button"
                onClick={navigateBack}
                className="inline-flex min-h-[46px] items-center gap-1.5 rounded-full bg-white/5 px-5 text-sm font-medium text-zinc-200 ring-1 ring-white/10"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                Back
              </button>
            </div>
            {externalPlayerItems && (
              <div className="mt-5 w-full max-w-sm border-t border-white/10 pt-4">
                <p className="text-xs font-medium text-zinc-400">Open in External Player</p>
                <div className="mt-2.5 flex flex-wrap justify-center gap-2">
                  {externalPlayerItems.map((item) => (
                    <a
                      key={item.label}
                      href={item.href}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-white/10 px-4 text-xs font-medium text-white ring-1 ring-white/15 hover:bg-white/15"
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      {item.label}
                    </a>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Next-episode overlay */}
        {endedNext && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-black/80 px-6 text-center backdrop-blur-sm">
            <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Up next</p>
            <p className="mt-1.5 max-w-md text-lg font-semibold leading-snug">{endedNext.title}</p>
            <div className="mt-6 flex gap-3">
              <button
                type="button"
                onClick={() => {
                  setCurrent(endedNext);
                  setEndedNext(null);
                  setCountdown(null);
                }}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-full bg-[var(--color-accent)] px-6 text-sm font-semibold text-[var(--color-accent-ink)]"
              >
                <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                Play next{countdown !== null ? ` (${countdown})` : ''}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEndedNext(null);
                  setCountdown(null);
                }}
                className="inline-flex min-h-[48px] items-center rounded-full bg-white/10 px-6 text-sm font-medium text-white ring-1 ring-white/15"
              >
                Done
              </button>
            </div>
          </div>
        )}

        {/* Top Chrome */}
        <div
          className={`absolute inset-x-0 top-0 bg-gradient-to-b from-black/80 via-black/40 to-transparent transition-opacity duration-200 ${
            (chrome || !playing) && !activeSheet ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
          <div className="pt-safe flex items-center gap-3 px-3 py-3">
            <button
              type="button"
              aria-label="Back"
              onClick={navigateBack}
              className="nuvio-glass inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/15 text-white active:scale-95"
            >
              <ChevronLeft className="h-5 w-5" aria-hidden="true" />
            </button>
            <div className="min-w-0 flex-1">
              <p className="truncate text-base font-semibold">{current?.title}</p>
              {current?.season !== undefined && current?.episode !== undefined && (
                <p className="text-xs text-zinc-300">
                  Season {current.season} · Episode {current.episode}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Bottom Chrome */}
        <div
          className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/55 to-transparent transition-opacity duration-200 ${
            (chrome || !playing) && !activeSheet ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
          <div className="pb-safe px-4 pb-3 pt-10">
            <SeekBar
              videoRef={videoRef}
              seekSignal={seekSignal}
              onScrubStart={pokeChrome}
              visible={(chrome || !playing) && !activeSheet}
            />

            <div className="mt-2 flex items-center gap-1">
              <button
                type="button"
                aria-label={playing ? 'Pause' : 'Play'}
                onClick={togglePlay}
                className="inline-flex h-11 w-11 items-center justify-center rounded-full text-white active:bg-white/10"
              >
                {playing ? (
                  <Pause className="h-5 w-5 fill-current" aria-hidden="true" />
                ) : (
                  <Play className="h-5 w-5 fill-current" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                aria-label={muted ? 'Unmute' : 'Mute'}
                onClick={() => {
                  const v = videoRef.current;
                  if (!v) return;
                  pokeChrome();
                  v.muted = !v.muted;
                  setMuted(v.muted);
                }}
                className="inline-flex h-11 w-11 items-center justify-center rounded-full text-white active:bg-white/10"
              >
                {muted ? (
                  <VolumeX className="h-5 w-5" aria-hidden="true" />
                ) : (
                  <Volume2 className="h-5 w-5" aria-hidden="true" />
                )}
              </button>

              <span className="flex-1" />

              <button
                type="button"
                aria-label="Subtitles"
                aria-pressed={activeSubId !== null}
                onClick={() => setActiveSheet('subtitles')}
                className={`inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-xs font-medium active:bg-white/10 ${
                  activeSubId !== null ? 'text-[var(--color-accent)]' : 'text-white'
                }`}
              >
                <Subtitles className="h-5 w-5" aria-hidden="true" />
                <span className="hidden sm:inline">Subtitles</span>
              </button>

              <button
                type="button"
                aria-label="Quality and audio"
                onClick={() => setActiveSheet('quality')}
                className="inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-white active:bg-white/10"
              >
                <SlidersHorizontal className="h-5 w-5" aria-hidden="true" />
                <span className="hidden sm:inline">
                  {playbackRate !== 1 ? `${playbackRate}x` : 'Quality'}
                </span>
              </button>

              <button
                type="button"
                aria-label="Sources"
                onClick={() => void openSourcesSheet()}
                className="inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-white active:bg-white/10"
              >
                <Layers className="h-5 w-5" aria-hidden="true" />
                <span className="hidden sm:inline">Sources</span>
              </button>

              {typeof document !== 'undefined' && 'pictureInPictureEnabled' in document && (
                <button
                  type="button"
                  aria-label="Picture in picture"
                  onClick={() => void togglePip()}
                  className="hidden h-11 w-11 items-center justify-center rounded-full text-white active:bg-white/10 sm:inline-flex"
                >
                  <PictureInPicture2 className="h-5 w-5" aria-hidden="true" />
                </button>
              )}

              <button
                type="button"
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                onClick={toggleFullscreen}
                className="inline-flex h-11 w-11 items-center justify-center rounded-full text-white active:bg-white/10"
              >
                {isFullscreen ? (
                  <Minimize className="h-5 w-5" aria-hidden="true" />
                ) : (
                  <Maximize className="h-5 w-5" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Dismissible Bottom Sheets */}
        {activeSheet && (
          <div
            className="absolute inset-0 z-20 flex items-end justify-center bg-black/55 backdrop-blur-[2px]"
            onClick={() => setActiveSheet(null)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={
                activeSheet === 'subtitles'
                  ? 'Subtitles'
                  : activeSheet === 'quality'
                    ? 'Quality and audio'
                    : 'Sources'
              }
              onClick={(e) => e.stopPropagation()}
              className="nuvio-glass pb-safe max-h-[75dvh] w-full max-w-xl overflow-y-auto rounded-t-3xl border-t border-white/15 px-5 pb-6 pt-4 text-white shadow-2xl"
            >
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-base font-semibold">
                  {activeSheet === 'subtitles'
                    ? 'Subtitles'
                    : activeSheet === 'quality'
                      ? 'Quality & Audio'
                      : 'Switch Source'}
                </h2>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setActiveSheet(null)}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-zinc-200 active:bg-white/20"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {/* Subtitles Sheet */}
              {activeSheet === 'subtitles' && (
                <div>
                  <ul role="radiogroup" aria-label="Subtitle track" className="space-y-1">
                    <li>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={activeSubId === null}
                        onClick={() => selectSubtitle(null)}
                        className="flex min-h-[46px] w-full items-center justify-between rounded-xl px-3 text-left text-sm font-medium hover:bg-white/5"
                      >
                        <span>Off</span>
                        {activeSubId === null && (
                          <Check className="h-4 w-4 text-[var(--color-accent)]" aria-hidden="true" />
                        )}
                      </button>
                    </li>
                    {mergedSubtitles.map((sub) => (
                      <li key={sub.id}>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={activeSubId === sub.id}
                          disabled={sub.unsupported}
                          onClick={() => selectSubtitle(sub)}
                          className="flex min-h-[46px] w-full items-center justify-between rounded-xl px-3 text-left text-sm hover:bg-white/5 disabled:opacity-40"
                        >
                          <span className="min-w-0 flex-1 truncate">
                            {sub.label}
                            {sub.source === 'embedded' && (
                              <span className="ml-2 text-xs text-zinc-400">Embedded</span>
                            )}
                            {sub.unsupported && (
                              <span className="ml-2 text-xs text-zinc-400">
                                Format not supported
                              </span>
                            )}
                          </span>
                          {activeSubId === sub.id && (
                            <Check className="h-4 w-4 shrink-0 text-[var(--color-accent)]" aria-hidden="true" />
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                  {mergedSubtitles.length === 0 && (
                    <p className="px-3 py-2 text-xs text-zinc-400">
                      No subtitle tracks available for this stream.
                    </p>
                  )}
                </div>
              )}

              {/* Quality & Audio Sheet */}
              {activeSheet === 'quality' && (
                <div className="space-y-5">
                  <div>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Video Quality
                    </p>
                    {levels.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            playerHandleRef.current?.setLevel(-1);
                            setActiveLevel(-1);
                          }}
                          className={`inline-flex min-h-[38px] items-center rounded-full px-3.5 text-xs font-semibold ${
                            activeLevel === -1
                              ? 'bg-[var(--color-accent)] text-[var(--color-accent-ink)]'
                              : 'bg-white/10 text-zinc-200'
                          }`}
                        >
                          Auto
                        </button>
                        {levels.map((lvl) => (
                          <button
                            key={lvl.index}
                            type="button"
                            onClick={() => {
                              playerHandleRef.current?.setLevel(lvl.index);
                              setActiveLevel(lvl.index);
                            }}
                            className={`inline-flex min-h-[38px] items-center rounded-full px-3.5 text-xs font-semibold ${
                              activeLevel === lvl.index
                                ? 'bg-[var(--color-accent)] text-[var(--color-accent-ink)]'
                                : 'bg-white/10 text-zinc-200'
                            }`}
                          >
                            {lvl.label}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-zinc-400">
                        Automatic (managed by stream / browser)
                      </p>
                    )}
                  </div>

                  {audioTracks.length > 0 && (
                    <div>
                      <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                        Audio Track
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {audioTracks.map((track) => (
                          <button
                            key={track.index}
                            type="button"
                            onClick={() => {
                              playerHandleRef.current?.setAudioTrack(track.index);
                              setActiveAudio(track.index);
                            }}
                            className={`inline-flex min-h-[38px] items-center rounded-full px-3.5 text-xs font-semibold ${
                              activeAudio === track.index
                                ? 'bg-[var(--color-accent)] text-[var(--color-accent-ink)]'
                                : 'bg-white/10 text-zinc-200'
                            }`}
                          >
                            {track.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Playback Speed
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {RATES.map((r) => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => {
                            playbackRateRef.current = r;
                            setPlaybackRate(r);
                            if (videoRef.current) videoRef.current.playbackRate = r;
                          }}
                          className={`inline-flex min-h-[38px] items-center rounded-full px-3.5 text-xs font-semibold ${
                            playbackRate === r
                              ? 'bg-[var(--color-accent)] text-[var(--color-accent-ink)]'
                              : 'bg-white/10 text-zinc-200'
                          }`}
                        >
                          {r}x
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Sources Sheet */}
              {activeSheet === 'sources' && (
                <div>
                  {sourcesLoading && (
                    <p className="py-4 text-center text-sm text-zinc-400">Loading sources...</p>
                  )}
                  {sourcesError && (
                    <p className="rounded-xl bg-white/5 px-3 py-2.5 text-sm text-[var(--color-error)]">
                      {sourcesError}
                    </p>
                  )}
                  {!sourcesLoading && sources && sources.length === 0 && (
                    <p className="py-4 text-center text-sm text-zinc-400">
                      No alternative playable sources found.
                    </p>
                  )}
                  {!sourcesLoading && sources && sources.length > 0 && (
                    <ul className="space-y-2">
                      {sources.map((stream, i) => {
                        const isCurrent = stream.url === current?.url;
                        return (
                          <li key={`${stream.url}-${i}`}>
                            <button
                              type="button"
                              onClick={() => {
                                if (!stream.url || !current) return;
                                saveProgress();
                                setError(null);
                                setCurrent({
                                  ...current,
                                  url: stream.url,
                                  addonManifestUrl: stream.addonManifestUrl,
                                  fallbackUrls: stream.fallbackUrls,
                                });
                                setActiveSheet(null);
                              }}
                              className={`flex w-full items-start justify-between gap-3 rounded-2xl border p-3 text-left transition ${
                                isCurrent
                                  ? 'border-[var(--color-accent)] bg-white/10'
                                  : 'border-white/10 bg-white/5 hover:bg-white/10'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-semibold">
                                  {stream.name || stream.addonName}
                                </p>
                                {(stream.title || stream.description) && (
                                  <p className="mt-0.5 line-clamp-2 text-xs text-zinc-300">
                                    {stream.title || stream.description}
                                  </p>
                                )}
                                {stream.badges.length > 0 && (
                                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                                    {stream.badges.map((b) => (
                                      <span
                                        key={b}
                                        className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-zinc-200"
                                      >
                                        {b}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                              {isCurrent && (
                                <Check
                                  className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-accent)]"
                                  aria-hidden="true"
                                />
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {externalPlayerItems && (
                    <div className="mt-4 border-t border-white/10 pt-4">
                      <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                        Open in External Player
                      </p>
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        {externalPlayerItems.map((item) => (
                          <a
                            key={item.label}
                            href={item.href}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-white/10 px-4 text-xs font-medium text-white ring-1 ring-white/15 hover:bg-white/15"
                          >
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            {item.label}
                          </a>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
