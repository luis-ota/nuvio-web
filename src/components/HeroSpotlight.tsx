import { useEffect, useState } from 'react';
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

export function HeroSpotlight({
  items,
  autoRotateMs = 7000,
  onPlay,
  onMoreInfo,
  onItemChange,
  className = '',
}: HeroSpotlightProps) {
  const [index, setIndex] = useState(0);
  const [progress, setProgress] = useState(0);
  const [paused, setPaused] = useState(false);

  const count = items.length;
  const active = count > 0 ? items[Math.min(index, count - 1)] : undefined;

  useEffect(() => {
    if (index > count - 1) {
      setIndex(Math.max(0, count - 1));
      setProgress(0);
    }
  }, [count, index]);

  useEffect(() => {
    setProgress(0);
  }, [index]);

  useEffect(() => {
    if (active) onItemChange?.(index, active);
    // onItemChange is intentionally not a dependency: rotating must not restart on parent re-renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  useEffect(() => {
    if (paused || autoRotateMs <= 0 || count <= 1) return;
    const timer = window.setInterval(() => {
      setProgress((prev) => Math.min(1, prev + TICK_MS / autoRotateMs));
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [paused, autoRotateMs, count, index]);

  useEffect(() => {
    if (progress >= 1 && count > 1 && autoRotateMs > 0 && !paused) {
      setIndex((prev) => (prev + 1) % count);
    }
  }, [progress, count, autoRotateMs, paused]);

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
      {/* Backdrops: only the active slide is visible, others cross-fade out. */}
      {items.map((item, i) => (
        <div
          key={item.id}
          aria-hidden={i !== index}
          className={`absolute inset-0 transition-opacity duration-700 ${
            i === index ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
          <img
            src={item.backdropUrl}
            alt={i === index ? (item.backdropAlt ?? item.title) : ''}
            loading={i === 0 ? 'eager' : 'lazy'}
            decoding="async"
            fetchPriority={i === index ? 'high' : undefined}
            className="h-full w-full object-cover"
            draggable={false}
          />
        </div>
      ))}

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
                  setProgress(0);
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
                      className="block h-full rounded-full bg-[var(--color-accent)]"
                      style={{
                        width:
                          autoRotateMs > 0
                            ? `${Math.max(12, Math.round(progress * 100))}%`
                            : '100%',
                      }}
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
