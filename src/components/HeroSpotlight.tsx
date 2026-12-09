import { useEffect, useRef, useState } from 'react';
import { Info, Play, Star } from 'lucide-react';

export interface HeroSpotlightItem {
  id: string;
  title: string;
  /** Landscape backdrop URL. */
  backdropUrl: string;
  backdropAlt?: string;
  year?: string | number;
  rating?: string | number;
  duration?: string;
  genres?: string[];
  overview?: string;
}

export interface HeroSpotlightProps {
  items: HeroSpotlightItem[];
  /** Auto-rotate period in ms. Defaults to 7000; pass 0 to disable. */
  autoRotateMs?: number;
  onPlay?: (item: HeroSpotlightItem) => void;
  onMoreInfo?: (item: HeroSpotlightItem) => void;
  onItemChange?: (index: number, item: HeroSpotlightItem) => void;
  className?: string;
}

const TICK_MS = 50;

interface BackdropImageSource {
  src: string;
  srcSet?: string;
  fallbackSrc: string;
}

/**
 * Addons (Cinemeta and friends) hand out TMDB image URLs such as
 * /t/p/original/... or /t/p/w1280/... where the size lives in the path
 * and any size can be served for the same image file. Only for that
 * exact hostname/pattern pair do we rewrite to a bounded width variant
 * (w780 for small screens, w1280 as the default src); every other URL
 * (e.g. the picsum demo/fallback images, which already carry their
 * pixel size in the path) is passed through untouched. The original
 * URL is kept as fallbackSrc so a failed rewritten request can retry
 * with the exact URL the addon provided.
 */
function resolveBackdropImage(url: string): BackdropImageSource {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== 'image.tmdb.org') {
      return { src: url, fallbackSrc: url };
    }
    const match = parsed.pathname.match(/^\/t\/p\/(?:original|w\d+)\/(.+)$/);
    if (!match) {
      return { src: url, fallbackSrc: url };
    }
    const file = match[1];
    const buildSizedUrl = (size: string) => {
      const sized = new URL(url);
      sized.pathname = `/t/p/${size}/${file}`;
      sized.search = '';
      sized.hash = '';
      return sized.toString();
    };
    const smallUrl = buildSizedUrl('w780');
    const largeUrl = buildSizedUrl('w1280');
    return {
      src: largeUrl,
      srcSet: `${smallUrl} 780w, ${largeUrl} 1280w`,
      fallbackSrc: url,
    };
  } catch {
    return { src: url, fallbackSrc: url };
  }
}

type IdleCapableWindow = Window & {
  requestIdleCallback?: (
    callback: () => void,
    options?: { timeout: number },
  ) => number;
  cancelIdleCallback?: (handle: number) => void;
};

export function HeroSpotlight({
  items,
  autoRotateMs = 7000,
  onPlay,
  onMoreInfo,
  onItemChange,
  className = '',
}: HeroSpotlightProps) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [isDocumentHidden, setIsDocumentHidden] = useState(
    () => typeof document !== 'undefined' && document.hidden,
  );
  const [isInViewport, setIsInViewport] = useState(true);
  const [fadingIndex, setFadingIndex] = useState<number | null>(null);
  const [lastIndex, setLastIndex] = useState(0);
  const [revealedIndex, setRevealedIndex] = useState(0);

  const sectionRef = useRef<HTMLElement>(null);
  const progressRef = useRef(0);
  const progressFillRef = useRef<HTMLSpanElement>(null);

  const count = items.length;
  const active = count > 0 ? items[Math.min(index, count - 1)] : undefined;
  const rotationPaused = paused || isDocumentHidden || !isInViewport;

  // Adjust state during render (React's derived-state pattern) so the
  // outgoing slide is already recorded in the same commit that changes
  // the active index; both slides then cross-fade together instead of
  // the outgoing slide unmounting for a frame first.
  if (lastIndex !== index) {
    setLastIndex(index);
    setFadingIndex(lastIndex);
  }

  useEffect(() => {
    const onVisibilityChange = () => setIsDocumentHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibilityChange);
    onVisibilityChange();
    return () =>
      document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  useEffect(() => {
    const section = sectionRef.current;
    if (!section || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setIsInViewport(entry.isIntersecting);
      },
      { threshold: 0 },
    );
    observer.observe(section);
    return () => observer.disconnect();
  }, [count]);

  useEffect(() => {
    if (index > count - 1) {
      setIndex(Math.max(0, count - 1));
    }
  }, [count, index]);

  useEffect(() => {
    if (active) onItemChange?.(index, active);
    // onItemChange is intentionally not a dependency: rotating must not restart on parent re-renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  // Release the outgoing slide (and its decoded image layer) once its
  // fade has ended.
  useEffect(() => {
    if (fadingIndex === null) return;
    const timer = window.setTimeout(() => setFadingIndex(null), 750);
    return () => window.clearTimeout(timer);
  }, [fadingIndex]);

  // The incoming slide mounts hidden (its image was idle-preloaded, so it
  // only needs a frame to decode) and is revealed on the next frame so
  // the opacity transition still runs instead of popping in.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setRevealedIndex(index));
    return () => window.cancelAnimationFrame(frame);
  }, [index]);

  useEffect(() => {
    progressRef.current = 0;
    if (progressFillRef.current) {
      progressFillRef.current.style.width =
        autoRotateMs > 0 ? '12%' : '100%';
    }
  }, [index, autoRotateMs]);

  // Progress is written straight to the pill DOM node via a ref instead
  // of state, so the 50ms tick no longer re-renders every backdrop, and
  // the timer does not run at all while the tab is hidden, the hero is
  // scrolled out of view, or the user is interacting with it.
  useEffect(() => {
    if (rotationPaused || autoRotateMs <= 0 || count <= 1) return;
    const timer = window.setInterval(() => {
      progressRef.current = Math.min(
        1,
        progressRef.current + TICK_MS / autoRotateMs,
      );
      if (progressRef.current >= 1) {
        setIndex((prev) => (prev + 1) % count);
        return;
      }
      if (progressFillRef.current) {
        progressFillRef.current.style.width = `${Math.max(
          12,
          Math.round(progressRef.current * 100),
        )}%`;
      }
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [rotationPaused, autoRotateMs, count, index]);

  // Warm the cache for exactly the next slide during idle time, after
  // the first paint, instead of downloading every backdrop up front.
  // Skipped on hidden/offscreen heroes and on Save-Data / slow networks.
  useEffect(() => {
    if (count <= 1 || isDocumentHidden || !isInViewport) return;
    const nextItem = items[(index + 1) % count];
    if (!nextItem) return;
    const connection = (
      navigator as Navigator & {
        connection?: { saveData?: boolean; effectiveType?: string };
      }
    ).connection;
    if (
      connection?.saveData ||
      connection?.effectiveType === 'slow-2g' ||
      connection?.effectiveType === '2g' ||
      connection?.effectiveType === '3g'
    ) {
      return;
    }
    const image = resolveBackdropImage(nextItem.backdropUrl);
    const preloadNext = () => {
      const preload = new Image();
      if (image.srcSet) {
        preload.setAttribute('srcset', image.srcSet);
        preload.sizes = '100vw';
      }
      (preload as HTMLImageElement & { fetchPriority?: string }).fetchPriority =
        'low';
      preload.src = image.src;
    };
    const idleWindow = window as IdleCapableWindow;
    if (typeof idleWindow.requestIdleCallback === 'function') {
      const handle = idleWindow.requestIdleCallback(preloadNext, {
        timeout: 2000,
      });
      return () => idleWindow.cancelIdleCallback?.(handle);
    }
    const timer = window.setTimeout(preloadNext, 200);
    return () => window.clearTimeout(timer);
  }, [index, count, items, isDocumentHidden, isInViewport]);

  if (!active) return null;

  const metaParts = [
    active.year,
    active.duration,
    ...(active.genres ?? []),
  ].filter((value) => value !== undefined && value !== '');

  const pause = () => setPaused(true);
  const resume = () => setPaused(false);

  return (
    <section
      ref={sectionRef}
      aria-roledescription="carousel"
      aria-label={`Featured: ${active.title}`}
      className={`relative h-[60dvh] min-h-[430px] max-h-[600px] overflow-hidden bg-[var(--color-bg)] text-[var(--color-text)] ${className}`}
      onPointerDown={pause}
      onPointerUp={resume}
      onPointerCancel={resume}
      onPointerLeave={resume}
      onTouchStart={pause}
      onTouchEnd={resume}
      onFocusCapture={pause}
      onBlurCapture={resume}
      onMouseEnter={pause}
      onMouseLeave={resume}
    >
      {/* Backdrops: only the active slide and the outgoing slide are
          mounted, so at most two decoded layers exist and non-active
          slides never compete with the first (LCP) image for bandwidth.
          The cross-fade animates opacity only. */}
      {items.map((item, i) => {
        const isActiveSlide = i === index;
        const isFadingSlide =
          !isActiveSlide && fadingIndex !== null && i === fadingIndex;
        if (!isActiveSlide && !isFadingSlide) return null;
        const image = resolveBackdropImage(item.backdropUrl);
        const isVisibleSlide = isActiveSlide && revealedIndex === index;
        return (
          <div
            key={item.id}
            aria-hidden={i !== index}
            className={`absolute inset-0 transition-opacity duration-700 [backface-visibility:hidden] [will-change:opacity] ${
              isVisibleSlide ? 'opacity-100' : 'pointer-events-none opacity-0'
            }`}
          >
            <img
              src={image.src}
              srcSet={image.srcSet}
              sizes={image.srcSet ? '100vw' : undefined}
              alt={isActiveSlide ? (item.backdropAlt ?? item.title) : ''}
              loading={isActiveSlide ? 'eager' : 'lazy'}
              decoding="async"
              fetchPriority={isActiveSlide ? 'high' : 'low'}
              className="h-full w-full object-cover"
              draggable={false}
              onError={(event) => {
                const img = event.currentTarget;
                if (img.dataset.fallbackApplied === '1') return;
                if (image.fallbackSrc === image.src) return;
                img.dataset.fallbackApplied = '1';
                img.removeAttribute('srcset');
                img.removeAttribute('sizes');
                img.src = image.fallbackSrc;
              }}
            />
          </div>
        );
      })}

      {/* Top status-bar scrim */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-black/55 to-transparent"
      />

      {/* Bottom & side gradient scrims melting cleanly into var(--color-bg) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[var(--color-bg)] via-[var(--color-bg)]/40 to-transparent"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[var(--color-bg)]/70 via-transparent to-transparent"
      />

      {/* Content */}
      <div className="absolute inset-x-0 bottom-0 px-4 pb-11 sm:px-6">
        <div aria-live="polite">
          <h1 className="max-w-xl text-3xl font-bold leading-tight tracking-tight drop-shadow sm:text-4xl">
            {active.title}
          </h1>

          {(active.rating !== undefined && active.rating !== '' || metaParts.length > 0) && (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-zinc-200">
              {active.rating !== undefined && active.rating !== '' && (
                <span className="inline-flex items-center gap-1">
                  <Star
                    className="h-3.5 w-3.5 fill-amber-400 text-amber-400"
                    aria-hidden="true"
                  />
                  <span>{active.rating}</span>
                </span>
              )}
              {active.rating !== undefined &&
                active.rating !== '' &&
                metaParts.length > 0 && <span aria-hidden="true">·</span>}
              {metaParts.length > 0 && <span>{metaParts.join('  ·  ')}</span>}
            </div>
          )}

          {active.overview && (
            <p className="mt-2 line-clamp-2 max-w-xl text-sm leading-5 text-zinc-300">
              {active.overview}
            </p>
          )}
        </div>

        <div className="mt-4 flex items-center gap-3">
          <button
            type="button"
            onClick={() => onPlay?.(active)}
            className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-2xl bg-[var(--color-accent)] px-6 text-base font-semibold text-[var(--color-accent-ink)] outline-none transition hover:opacity-95 active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-bg)] sm:flex-none sm:px-8"
          >
            <Play className="h-4 w-4 fill-current" aria-hidden="true" />
            Play
          </button>
          <button
            type="button"
            onClick={() => onMoreInfo?.(active)}
            className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-2xl bg-white/12 px-6 text-base font-semibold text-white ring-1 ring-white/20 backdrop-blur-md outline-none transition hover:bg-white/20 active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-bg)] sm:flex-none sm:px-8"
          >
            <Info className="h-4 w-4" aria-hidden="true" />
            More Info
          </button>
        </div>
      </div>

      {/* Indicator pills with animated progress fill inside active pill */}
      {count > 1 && (
        <div className="absolute inset-x-0 bottom-0 flex justify-center pb-0.5">
          {items.map((item, i) => {
            const isActive = i === index;
            return (
              <button
                key={item.id}
                type="button"
                aria-label={`Show ${item.title}`}
                aria-current={isActive ? 'true' : undefined}
                onClick={() => {
                  progressRef.current = 0;
                  if (progressFillRef.current) {
                    progressFillRef.current.style.width = '12%';
                  }
                  setIndex(i);
                }}
                className="flex h-[44px] w-8 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                <span
                  className={`relative block h-1.5 overflow-hidden rounded-full transition-all duration-300 ${
                    isActive ? 'w-7 bg-white/25' : 'w-1.5 bg-white/40 hover:bg-white/60'
                  }`}
                >
                  {isActive && (
                    <span
                      ref={progressFillRef}
                      className="block h-full rounded-full bg-[var(--color-accent)]"
                      style={{ width: autoRotateMs > 0 ? '12%' : '100%' }}
                    />
                  )}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

export default HeroSpotlight;
