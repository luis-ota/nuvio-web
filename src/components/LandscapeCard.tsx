import { memo, useCallback, useMemo, useState, type MouseEvent } from 'react';
import { Film, Play, X } from 'lucide-react';

export interface LandscapeCardProps {
  id?: string;
  title: string;
  subtitle?: string;
  imageUrl: string;
  progress?: number;
  onSelect?: () => void;
  onRemove?: () => void;
  className?: string;
}

/**
 * Progress rounded to a whole percent. Sub-percent sync ticks reuse the
 * same bucket, so they neither re-render the card nor repaint the bar.
 */
function progressBucket(progress: number | undefined): number | undefined {
  if (progress === undefined) return undefined;
  const percent = progress <= 1 ? progress * 100 : progress;
  const rounded = Math.round(percent);
  if (Number.isNaN(rounded)) return undefined;
  return Math.min(100, Math.max(0, rounded));
}

// Image URLs arrive raw from user addons (opaque strings) or from this
// repo's picsum demo/fallback generators, so they are never rewritten by
// guessing: a srcSet is built only for the two strictly anchored CDN
// shapes already used by PosterCard/HeroSpotlight. Any other URL renders
// with its original src untouched. The card renders at 16:9 in a box at
// most ~370 CSS px wide, so candidates target that box instead of
// decoding a full portrait poster (e.g. 500x750) for a small 16:9 crop.
const TMDB_IMAGE_URL_RE =
  /^https:\/\/image\.tmdb\.org\/t\/p\/(?:w185|w342|w500|w780|w1280|original)\/([A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp))$/;
const PICSUM_SEED_POSTER_URL_RE =
  /^https:\/\/picsum\.photos\/seed\/([A-Za-z0-9\-._~%]+)\/500\/750$/;
// w780 is the largest standard TMDB poster width; never offer a size
// segment the CDN does not serve for poster files.
const TMDB_CANDIDATE_WIDTHS = [342, 500, 780] as const;
const PICSUM_CANDIDATE_WIDTHS = [400, 640, 900, 1280] as const;

function buildImageSrcSet(imageUrl: string): string | undefined {
  const tmdb = TMDB_IMAGE_URL_RE.exec(imageUrl);
  if (tmdb) {
    const file = tmdb[1];
    return TMDB_CANDIDATE_WIDTHS.map(
      (width) => `https://image.tmdb.org/t/p/w${width}/${file} ${width}w`,
    ).join(', ');
  }

  const picsum = PICSUM_SEED_POSTER_URL_RE.exec(imageUrl);
  if (picsum) {
    const seed = picsum[1];
    return PICSUM_CANDIDATE_WIDTHS.map(
      (width) =>
        `https://picsum.photos/seed/${seed}/${width}/${Math.round((width * 9) / 16)} ${width}w`,
    ).join(', ');
  }

  return undefined;
}

function LandscapeCardComponent({
  title,
  subtitle,
  imageUrl,
  progress,
  onSelect,
  onRemove,
  className = '',
}: LandscapeCardProps) {
  const [imgError, setImgError] = useState(false);
  const [previousImageUrl, setPreviousImageUrl] = useState(imageUrl);

  // A new imageUrl must clear a previous error without a remount.
  if (previousImageUrl !== imageUrl) {
    setPreviousImageUrl(imageUrl);
    setImgError(false);
  }

  const srcSet = useMemo(() => buildImageSrcSet(imageUrl), [imageUrl]);

  const progressPercent = useMemo(() => progressBucket(progress), [progress]);

  // Transform-only fill: scaleX repaints on the compositor, unlike width %.
  const progressFillStyle = useMemo(
    () =>
      progressPercent === undefined
        ? undefined
        : { transform: `scaleX(${progressPercent / 100})` },
    [progressPercent],
  );

  const handleImageError = useCallback(() => {
    setImgError(true);
  }, []);

  const handleRemove = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      onRemove?.();
    },
    [onRemove],
  );

  return (
    <div
      className={`group relative shrink-0 snap-start [contain:layout_style] ${className}`}
    >
      <button
        type="button"
        onClick={onSelect}
        className="block w-full rounded-[12px] text-left outline-none transition-transform duration-150 active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-bg)]"
      >
        <div className="relative aspect-video overflow-hidden rounded-[12px] bg-[var(--color-surface-2)] ring-1 ring-white/10 transition-shadow duration-200 group-hover:ring-white/25">
          {!imgError && imageUrl ? (
            <img
              src={imageUrl}
              srcSet={srcSet}
              alt={title}
              width={480}
              height={270}
              // Covers the fixed 240-272px rail and the fluid library grid.
              sizes="(max-width: 639px) 94vw, (max-width: 1023px) 50vw, 33vw"
              loading="lazy"
              decoding="async"
              fetchPriority="low"
              onError={handleImageError}
              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
              draggable={false}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[var(--color-surface-2)] to-[var(--color-surface)]">
              <Film className="h-8 w-8 text-[var(--color-dim)]" aria-hidden="true" />
            </div>
          )}

          {/* Bottom scrim */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent"
          />

          {/* Subtle play badge. Solid fill, no per-card backdrop blur. */}
          <span
            aria-hidden="true"
            className="absolute bottom-3 left-3 inline-flex h-8 w-8 items-center justify-center rounded-full bg-black/50 text-white transition-transform duration-150 group-hover:scale-110"
          >
            <Play className="h-3.5 w-3.5 fill-current pl-0.5" />
          </span>

          {/* Title + subtitle */}
          <div className="absolute inset-x-3 bottom-3 pl-10">
            <p className="truncate text-sm font-semibold leading-tight text-white">
              {title}
            </p>
            {subtitle && (
              <p className="mt-0.5 truncate text-xs leading-tight text-zinc-300">
                {subtitle}
              </p>
            )}
          </div>

          {progressPercent !== undefined && progressPercent > 0 && (
            <span
              role="progressbar"
              aria-valuenow={progressPercent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`Watched ${progressPercent}%`}
              className="absolute inset-x-0 bottom-0 block h-1 bg-white/20"
            >
              <span
                className="absolute inset-0 origin-left bg-[var(--color-accent)]"
                style={progressFillStyle}
              />
            </span>
          )}
        </div>
      </button>

      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${title}`}
          onClick={handleRemove}
          className="absolute right-2 top-2 inline-flex h-8 w-8 items-center justify-center rounded-full bg-black/65 text-white transition-colors hover:bg-black/85 active:scale-95"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function areLandscapeCardPropsEqual(
  prev: LandscapeCardProps,
  next: LandscapeCardProps,
): boolean {
  return (
    prev.id === next.id &&
    prev.title === next.title &&
    prev.subtitle === next.subtitle &&
    prev.imageUrl === next.imageUrl &&
    prev.className === next.className &&
    prev.onSelect === next.onSelect &&
    prev.onRemove === next.onRemove &&
    progressBucket(prev.progress) === progressBucket(next.progress)
  );
}

export const LandscapeCard = memo(
  LandscapeCardComponent,
  areLandscapeCardPropsEqual,
);

export default LandscapeCard;
