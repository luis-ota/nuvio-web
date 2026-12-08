/* Playback engine — the only place allowed to import hls.js, and only
   via dynamic import() so it stays out of the initial bundle.
   On iPhone Safari the browser plays HLS natively (no MSE needed). */

export interface PlayerHandle {
  destroy(): void;
}

type HlsCtor = typeof import('hls.js').default;

function isNativeHls(video: HTMLVideoElement): boolean {
  return video.canPlayType('application/vnd.apple.mpegurl') !== '';
}

export function attachPlayer(
  video: HTMLVideoElement,
  src: string,
  onError?: (message: string) => void,
): PlayerHandle {
  let hls: InstanceType<HlsCtor> | null = null;
  let cancelled = false;

  const fail = (message: string) => {
    if (!cancelled) onError?.(message);
  };

  if (isNativeHls(video)) {
    video.src = src;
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
        hls = new Hls({ enableWorker: true });
        hls.loadSource(src);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          video.play().catch(() => undefined);
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (data.fatal) {
            if (data.type === (Hls as unknown as { ErrorTypes: { NETWORK_ERROR: string } }).ErrorTypes.NETWORK_ERROR) {
              hls?.startLoad();
            } else {
              fail('Playback failed. The stream may be offline — try another source.');
            }
          }
        });
      })
      .catch(() => fail('Could not load the HLS player.'));
  } else {
    video.src = src;
  }

  return {
    destroy() {
      cancelled = true;
      if (hls) {
        hls.destroy();
        hls = null;
      }
      video.removeAttribute('src');
      video.load();
    },
  };
}
