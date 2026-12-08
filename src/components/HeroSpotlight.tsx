import { useEffect, useState } from "react";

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
  className = "",
}: HeroSpotlightProps) {
  const [index, setIndex] = useState(0);
  const [progress, setProgress] = useState(0);
  const [paused, setPaused] = useState(false);

  const count = items.length;
  const active = count > 0 ? items[Math.min(index, count - 1)] : undefined;

  // Keep index in bounds if the items array shrinks.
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

  const meta = [
    active.year,
    active.rating !== undefined ? `★ ${active.rating}` : undefined,
    active.duration,
    ...(active.genres ?? []),
  ]
    .filter((value) => value !== undefined && value !== "")
    .join("  ·  ");

  const pause = () => setPaused(true);
  const resume = () => setPaused(false);

  return (
    <section
      aria-roledescription="carousel"
      aria-label={`Featured: ${active.title}`}
      className={`relative min-h-[400px] overflow-hidden bg-black text-white sm:min-h-[460px] ${className}`}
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
            i === index ? "opacity-100" : "pointer-events-none opacity-0"
          }`}
        >
          <img
            src={item.backdropUrl}
            alt={i === index ? (item.backdropAlt ?? item.title) : ""}
            loading={i === 0 ? "eager" : "lazy"}
            decoding="async"
            fetchPriority={i === index ? "high" : undefined}
            className="h-full w-full object-cover"
            draggable={false}
          />
        </div>
      ))}

      {/* Gradient scrims for legible text and buttons over any backdrop. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black via-black/35 to-transparent"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-r from-black/60 via-transparent to-transparent"
      />

      {/* Content */}
      <div className="absolute inset-x-0 bottom-0 px-4 pb-[calc(2.75rem+env(safe-area-inset-bottom))] sm:px-6">
        <div aria-live="polite">
          <h1 className="max-w-xl text-3xl font-bold leading-tight drop-shadow sm:text-4xl">
            {active.title}
          </h1>

          {meta && (
            <p className="mt-2 text-sm font-medium text-zinc-200">{meta}</p>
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
            className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-full bg-white px-6 text-base font-semibold text-black outline-none transition active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black sm:flex-none sm:px-8"
          >
            <span aria-hidden="true" className="text-sm">
              ▶
            </span>
            Play
          </button>
          <button
            type="button"
            onClick={() => onMoreInfo?.(active)}
            className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-full bg-white/15 px-6 text-base font-semibold text-white ring-1 ring-white/25 backdrop-blur-md outline-none transition active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black sm:flex-none sm:px-8"
          >
            <span
              aria-hidden="true"
              className="flex h-5 w-5 items-center justify-center rounded-full border border-current text-[11px] leading-none"
            >
              i
            </span>
            More Info
          </button>
        </div>
      </div>

      {/* Dots — 44px tall hit targets with a small visual dot. */}
      <div className="absolute inset-x-0 bottom-[calc(env(safe-area-inset-bottom)*0+0px)] flex justify-center pb-1">
        {items.map((item, i) => (
          <button
            key={item.id}
            type="button"
            aria-label={`Show ${item.title}`}
            aria-current={i === index ? "true" : undefined}
            onClick={() => {
              setProgress(0);
              setIndex(i);
            }}
            className="flex h-[44px] w-7 items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black rounded-full"
          >
            <span
              className={`block rounded-full transition-all duration-300 ${
                i === index ? "h-2 w-6 bg-white" : "h-2 w-2 bg-white/40"
              }`}
            />
          </button>
        ))}
      </div>

      {/* Auto-rotate progress line along the bottom edge. */}
      {autoRotateMs > 0 && count > 1 && (
        <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[3px] bg-white/15">
          <div
            className="h-full bg-red-600"
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
        </div>
      )}
    </section>
  );
}

export default HeroSpotlight;
