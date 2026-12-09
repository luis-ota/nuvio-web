/* Playback engine — the only place allowed to import hls.js, and only
   via dynamic import() so it stays out of the initial bundle.
   On iPhone Safari the browser plays HLS natively (no MSE needed). */

export interface PlayerLevel {
  index: number;
  label: string;
  height: number;
  bitrate: number;
}

export interface PlayerAudioTrack {
  index: number;
  label: string;
  lang: string;
}

export interface PlayerHandle {
  destroy(): void;
  setLevel(index: number): void;
  setAudioTrack(index: number): void;
}

export interface PlayerCallbacks {
  onError?: (message: string) => void;
  onLevels?: (levels: PlayerLevel[]) => void;
  onAudioTracks?: (tracks: PlayerAudioTrack[]) => void;
}

type HlsCtor = typeof import('hls.js').default;

function isNativeHls(video: HTMLVideoElement): boolean {
  return video.canPlayType('application/vnd.apple.mpegurl') !== '';
}

function formatVideoError(video: HTMLVideoElement): string {
  const code = video.error?.code;
  if (code === MediaError.MEDIA_ERR_NETWORK) {
    return 'Network error while loading the stream. Check your connection or try another source.';
  }
  if (code === MediaError.MEDIA_ERR_DECODE) {
    return 'This video format could not be decoded by your browser. Try another source.';
  }
  if (code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
    return 'This stream could not be loaded or is not supported in this browser.';
  }
  return 'Playback failed. The stream may be offline or blocked — try another source.';
}

interface NetworkInformationLike {
  effectiveType?: string;
  saveData?: boolean;
}

// Initial ABR bandwidth guess (bits/s) used to pick the first rendition.
// Chromium exposes effectiveType; Safari/Firefox fall back to a mid-tier
// guess. ABR replaces this with real measurements after the first fragment.
function initialBandwidthEstimateBps(): number {
  const connection = (navigator as unknown as { connection?: NetworkInformationLike }).connection;
  if (connection?.saveData) {
    return 1_000_000;
  }
  switch (connection?.effectiveType) {
    case 'slow-2g':
    case '2g':
      return 400_000;
    case '3g':
      return 1_500_000;
    case '4g':
      return 6_000_000;
    default:
      return 3_000_000;
  }
}

export function attachPlayer(
  video: HTMLVideoElement,
  src: string,
  callbacks: PlayerCallbacks | ((message: string) => void) = {},
): PlayerHandle {
  const opts: PlayerCallbacks =
    typeof callbacks === 'function' ? { onError: callbacks } : callbacks;

  let hls: InstanceType<HlsCtor> | null = null;
  let cancelled = false;
  let networkRetries = 0;
  let mediaRecovered = false;

  const fail = (message: string) => {
    if (!cancelled) opts.onError?.(message);
  };

  const onVideoError = () => {
    if (cancelled) return;
    fail(formatVideoError(video));
  };
  video.addEventListener('error', onVideoError);

  const emitLevels = (instance: InstanceType<HlsCtor>) => {
    if (cancelled) return;
    const levels: PlayerLevel[] = instance.levels.map((lvl, index) => ({
      index,
      label: lvl.height
        ? `${lvl.height}p`
        : lvl.name || (lvl.bitrate ? `${Math.round(lvl.bitrate / 1000)} kbps` : `Level ${index + 1}`),
      height: lvl.height ?? 0,
      bitrate: lvl.bitrate ?? 0,
    }));
    opts.onLevels?.(levels);
  };

  const emitAudioTracks = (instance: InstanceType<HlsCtor>) => {
    if (cancelled) return;
    const tracks: PlayerAudioTrack[] = (instance.audioTracks ?? []).map((track, index) => ({
      index,
      label: track.name || track.lang || `Audio ${index + 1}`,
      lang: track.lang ?? '',
    }));
    opts.onAudioTracks?.(tracks);
  };

  if (isNativeHls(video)) {
    opts.onLevels?.([]);
    opts.onAudioTracks?.([]);
    video.src = src;
    video.load();
  } else if (src.includes('.m3u8')) {
    // Lazy chunk: hls.js (~100 KB gzip) loads only when a non-Safari
    // browser actually plays an HLS stream.
    import('hls.js')
      .then((mod) => {
        if (cancelled) return;
        const Hls = mod.default;
        if (!Hls.isSupported()) {
          fail('HLS playback is not supported in this browser.');
          return;
        }
        // VOD tuning: start at a sane rendition instead of hls.js's
        // lowest-level bandwidth-test fragment, and fail over fast on
        // dead sources (PlayerScreen swaps to a backup URL on fatal error).
        const bandwidthEstimate = initialBandwidthEstimateBps();
        hls = new Hls({
          enableWorker: true,
          // VOD only: LL-HLS part loading and live sync stay off.
          lowLatencyMode: false,
          // Skip the level-0 bitrate-test fragment; ABR picks the first
          // level from the estimate below instead of ramping up from 144p.
          testBandwidth: false,
          abrEwmaDefaultEstimate: bandwidthEstimate,
          abrEwmaDefaultEstimateMax: bandwidthEstimate,
          manifestLoadPolicy: {
            default: {
              maxTimeToFirstByteMs: 8_000,
              maxLoadTimeMs: 10_000,
              timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 },
              errorRetry: { maxNumRetry: 1, retryDelayMs: 500, maxRetryDelayMs: 2_000 },
            },
          },
          playlistLoadPolicy: {
            default: {
              maxTimeToFirstByteMs: 8_000,
              maxLoadTimeMs: 15_000,
              timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 },
              errorRetry: { maxNumRetry: 2, retryDelayMs: 500, maxRetryDelayMs: 4_000 },
            },
          },
          fragLoadPolicy: {
            default: {
              maxTimeToFirstByteMs: 10_000,
              maxLoadTimeMs: 60_000,
              timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 },
              errorRetry: { maxNumRetry: 3, retryDelayMs: 500, maxRetryDelayMs: 4_000 },
            },
          },
        });
        hls.loadSource(src);
        hls.attachMedia(video);

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!hls || cancelled) return;
          emitLevels(hls);
          emitAudioTracks(hls);
          video.play().catch(() => undefined);
        });

        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
          if (hls) emitAudioTracks(hls);
        });

        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal || cancelled || !hls) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 2) {
            networkRetries += 1;
            hls.startLoad();
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !mediaRecovered) {
            mediaRecovered = true;
            hls.recoverMediaError();
            return;
          }
          fail('Playback failed. The stream may be offline or blocked — try another source.');
        });
      })
      .catch(() => fail('Could not load the HLS player.'));
  } else {
    opts.onLevels?.([]);
    opts.onAudioTracks?.([]);
    video.src = src;
    video.load();
  }

  return {
    setLevel(index: number) {
      if (hls) {
        hls.currentLevel = index;
      }
    },
    setAudioTrack(index: number) {
      if (hls) {
        hls.audioTrack = index;
      }
    },
    destroy() {
      cancelled = true;
      video.removeEventListener('error', onVideoError);
      if (hls) {
        hls.destroy();
        hls = null;
      }
      video.removeAttribute('src');
      video.load();
    },
  };
}

export function buildExternalPlayerUrls(url: string): {
  outplayer: string;
  infuse: string;
  vlc: string;
} {
  const encoded = encodeURIComponent(url);
  return {
    outplayer: `outplayer://${url}`,
    infuse: `infuse://x-callback-url/play?url=${encoded}`,
    vlc: `vlc-x-callback://x-callback-url/stream?url=${encoded}`,
  };
}
