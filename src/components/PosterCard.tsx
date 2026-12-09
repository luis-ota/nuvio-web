import { memo, useCallback, useMemo, useState, type MouseEvent } from 'react';
import { Film, Star } from 'lucide-react';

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
   * Watch progress as a fraction (0-1, preferred) or a percent (1-100).
   * The bar is rendered only when this is provided and greater than 0.
   */
  progress?: number;
  /** Rail cards use fixed width; grid cards fill their grid column. */
  layout?: 'rail' | 'grid';
  /** When set the card renders as a link; otherwise it renders as a button. */
  href?: string;
  onSelect?: (event: MouseEvent, id?: string) => void;
  className?: string;
}

const layoutClasses: Record<'rail' | 'grid', string> = {
  rail: 'w-[128px] shrink-0 snap-start sm:w-[148px]',
  grid: 'w-full min-w-0',
};

// Displayed width per layout, so the browser can pick the smallest adequate
// srcSet candidate. Rail cards are fixed-width (see layoutClasses). Grid
// cards sit in `grid-cols-3` (base) / 4 (sm) / 5 (md) / 6 (lg) grids with a
// px-4 (32px) page gutter and 10px gaps, plus the desktop sidebar offset
// (76px at md, 208px at lg, per App.tsx).
const layoutSizes: Record<'rail' | 'grid', string> = {
  rail: '(min-width: 640px) 148px, 128px',
  grid:
    '(min-width: 1024px) calc((100vw - 290px) / 6), ' +
    '(min-width: 768px) calc((100vw - 148px) / 5), ' +
    '(min-width: 640px) calc((100vw - 62px) / 4), ' +
    'calc((100vw - 52px) / 3)',
};

const baseClassName =
  'group block rounded-[12px] text-left outline-none transition-transform duration-150 active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-bg)]';

// Poster URLs arrive raw from user addons (opaque strings) or from this
// repo's demo/fallback generators, so they are never rewritten by guessing:
// a srcSet is built only for two strictly anchored CDN shapes, and any
// other URL renders with its original src untouched.
// TMDB image CDN (used by real addons, not generated in this repo):
// /t/p/<standard-size>/<file> serves every standard size for the same
// underlying poster file, so only the size segment is substituted.
const TMDB_POSTER_URL_RE =
  /^https:\/\/image\.tmdb\.org\/t\/p\/(?:w185|w342|w500|w780|original)\/([A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp))$/;
// Demo catalog and screen fallbacks: picsum.photos/seed/<seed>/500/750
// serves the same seeded image at any requested dimensions.
const PICSUM_SEED_POSTER_URL_RE =
  /^https:\/\/picsum\.photos\/seed\/([A-Za-z0-9\-._~%]+)\/500\/750$/;

const TMDB_CANDIDATE_WIDTHS = [185, 342, 500, 780] as const;
const PICSUM_CANDIDATE_WIDTHS = [185, 342, 500] as const;

function buildPosterSrcSet(posterUrl: string): string | undefined {
  const tmdb = TMDB_POSTER_URL_RE.exec(posterUrl);
  if (tmdb) {
    const file = tmdb[1];
    return TMDB_CANDIDATE_WIDTHS.map(
      (width) => `https://image.tmdb.org/t/p/w${width}/${file} ${width}w`,
    ).join(', ');
  }

  const picsum = PICSUM_SEED_POSTER_URL_RE.exec(posterUrl);
  if (picsum) {
    const seed = picsum[1];
    return PICSUM_CANDIDATE_WIDTHS.map(
      (width) =>
        `https://picsum.photos/seed/${seed}/${width}/${Math.round(width * 1.5)} ${width}w`,
    ).join(', ');
  }

  return undefined;
}

function PosterCardInner({
  id,
  title,
  year,
  posterUrl,
  alt,
  rating,
  badge,
  progress,
  layout = 'rail',
  href,
  onSelect,
  className = '',
}: PosterCardProps) {
  const [imgError, setImgError] = useState(false);
  // Reset a previous image error when the URL changes (e.g. a library entry
  // enriched with a real poster after its fallback image failed), without
  // an extra effect/render pass.
  const [prevPosterUrl, setPrevPosterUrl] = useState(posterUrl);
  if (posterUrl !== prevPosterUrl) {
    setPrevPosterUrl(posterUrl);
    setImgError(false);
  }

  // Stable handler; setting imgError replaces the <img> with the fallback
  // block, so a broken URL can never retrigger onError in a loop.
  const handleImgError = useCallback(() => setImgError(true), []);

  const srcSet = useMemo(() => buildPosterSrcSet(posterUrl), [posterUrl]);

  const progressPercent =
    progress === undefined
      ? undefined
      : Math.min(100, Math.max(0, progress <= 1 ? progress * 100 : progress));
  const progressWidth =
    progressPercent !== undefined ? `${progressPercent}%` : undefined;

  const content = (
    <>
      <div className="relative aspect-[2/3] overflow-hidden rounded-[12px] bg-[var(--color-surface-2)] ring-1 ring-white/10 transition-all duration-200 group-hover:ring-white/25">
        {!imgError && posterUrl ? (
          <img
            src={posterUrl}
            srcSet={srcSet}
            sizes={layoutSizes[layout]}
            width={342}
            height={513}
            alt={alt ?? `${title} poster`}
            loading="lazy"
            decoding="async"
            fetchPriority="low"
            onError={handleImgError}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105 group-active:scale-105"
            draggable={false}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[var(--color-surface-2)] to-[var(--color-surface)] p-3 text-center">
            <Film
              className="h-7 w-7 text-[var(--color-dim)]"
              aria-hidden="true"
            />
            <span className="mt-2 line-clamp-2 text-[11px] font-medium text-[var(--color-dim)]">
              {title}
            </span>
          </div>
        )}

        {rating !== undefined && rating !== '' && (
          <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[11px] font-semibold leading-4 text-white backdrop-blur-sm">
            <Star
              className="h-3 w-3 fill-amber-400 text-amber-400"
              aria-hidden="true"
            />
            {rating}
          </span>
        )}

        {badge && (
          <span className="absolute right-2 top-2 rounded-full bg-[var(--color-accent)] px-2 py-0.5 text-[10px] font-bold leading-4 tracking-wide text-[var(--color-accent-ink)] shadow-sm">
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
            className="absolute inset-x-0 bottom-0 block h-1 bg-white/20"
          >
            <span
              className="block h-full bg-[var(--color-accent)]"
              style={{ width: progressWidth }}
            />
          </span>
        )}
      </div>

      <span className="mt-2 block px-0.5">
        <span className="block truncate text-sm font-medium leading-5 text-[var(--color-text)]">
          {title}
        </span>
        {year !== undefined && year !== '' && (
          <span className="mt-0.5 block text-xs leading-4 text-[var(--color-dim)]">
            {year}
          </span>
        )}
      </span>
    </>
  );

  const combinedClass = `${baseClassName} ${layoutClasses[layout]} ${className}`;

  if (href) {
    return (
      <a
        href={href}
        className={combinedClass}
        onClick={(event) => onSelect?.(event, id)}
      >
        {content}
      </a>
    );
  }

  return (
    <button
      type="button"
      className={combinedClass}
      onClick={(event) => onSelect?.(event, id)}
    >
      {content}
    </button>
  );
}

export const PosterCard = memo(PosterCardInner);

export default PosterCard;
