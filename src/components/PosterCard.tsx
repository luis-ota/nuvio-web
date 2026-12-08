import type { MouseEvent } from "react";

export interface PosterCardProps {
  id?: string;
  title: string;
  year?: string | number;
  /** Portrait poster URL, rendered at a fixed 2 / 3 aspect ratio. */
  posterUrl: string;
  alt?: string;
  /** Shown as a badge over the poster, e.g. 8.4 or "98%". */
  rating?: string | number;
  /** Optional extra badge, e.g. "NEW" or "4K", shown top-right. */
  badge?: string;
  /**
   * Watch progress as a fraction (0–1, preferred) or a percent (1–100).
   * The bar is rendered only when this is provided and greater than 0.
   */
  progress?: number;
  /** When set the card renders as a link; otherwise it renders as a button. */
  href?: string;
  onSelect?: (event: MouseEvent, id?: string) => void;
  className?: string;
}

const baseClassName =
  "group block w-[128px] shrink-0 snap-start rounded-xl text-left outline-none transition-transform duration-150 active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black sm:w-[148px]";

export function PosterCard({
  id,
  title,
  year,
  posterUrl,
  alt,
  rating,
  badge,
  progress,
  href,
  onSelect,
  className = "",
}: PosterCardProps) {
  const progressPercent =
    progress === undefined
      ? undefined
      : Math.min(100, Math.max(0, progress <= 1 ? progress * 100 : progress));

  const content = (
    <>
      <div className="relative aspect-[2/3] overflow-hidden rounded-xl bg-zinc-800 ring-1 ring-white/10">
        <img
          src={posterUrl}
          alt={alt ?? `${title} poster`}
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover transition-transform duration-300 group-active:scale-105"
          draggable={false}
        />

        {rating !== undefined && rating !== "" && (
          <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[11px] font-semibold leading-4 text-amber-300 backdrop-blur-sm">
            <span aria-hidden="true">★</span>
            {rating}
          </span>
        )}

        {badge && (
          <span className="absolute right-2 top-2 rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold leading-4 tracking-wide text-white">
            {badge}
          </span>
        )}

        {progressPercent !== undefined && progressPercent > 0 && (
          <span
            role="progressbar"
            aria-valuenow={Math.round(progressPercent)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`Watched ${Math.round(progressPercent)}%`}
            className="absolute inset-x-0 bottom-0 block h-1 bg-white/25"
          >
            <span
              className="block h-full bg-red-600"
              style={{ width: `${progressPercent}%` }}
            />
          </span>
        )}
      </div>

      <span className="mt-2 block px-0.5">
        <span className="block truncate text-sm font-medium leading-5 text-white">
          {title}
        </span>
        {year !== undefined && year !== "" && (
          <span className="mt-0.5 block text-xs leading-4 text-zinc-400">
            {year}
          </span>
        )}
      </span>
    </>
  );

  if (href) {
    return (
      <a
        href={href}
        className={`${baseClassName} ${className}`}
        onClick={(event) => onSelect?.(event, id)}
      >
        {content}
      </a>
    );
  }

  return (
    <button
      type="button"
      className={`${baseClassName} ${className}`}
      onClick={(event) => onSelect?.(event, id)}
    >
      {content}
    </button>
  );
}

export default PosterCard;
