import { useState } from 'react';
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

export function LandscapeCard({
  title,
  subtitle,
  imageUrl,
  progress,
  onSelect,
  onRemove,
  className = '',
}: LandscapeCardProps) {
  const [imgError, setImgError] = useState(false);

  const progressPercent =
    progress === undefined
      ? undefined
      : Math.min(100, Math.max(0, progress <= 1 ? progress * 100 : progress));

  return (
    <div className={`group relative shrink-0 snap-start ${className}`}>
      <button
        type="button"
        onClick={onSelect}
        className="block w-full rounded-[12px] text-left outline-none transition-transform duration-150 active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-bg)]"
      >
        <div className="relative aspect-video overflow-hidden rounded-[12px] bg-[var(--color-surface-2)] ring-1 ring-white/10 transition-all duration-200 group-hover:ring-white/25">
          {!imgError && imageUrl ? (
            <img
              src={imageUrl}
              alt={title}
              loading="lazy"
              decoding="async"
              onError={() => setImgError(true)}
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

          {/* Subtle play badge */}
          <span
            aria-hidden="true"
            className="absolute bottom-3 left-3 inline-flex h-8 w-8 items-center justify-center rounded-full bg-white/20 text-white backdrop-blur-md transition-transform duration-150 group-hover:scale-110"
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
              aria-valuenow={Math.round(progressPercent)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`Watched ${Math.round(progressPercent)}%`}
              className="absolute inset-x-0 bottom-0 block h-1 bg-white/20"
            >
              <span
                className="block h-full bg-[var(--color-accent)]"
                style={{ width: `${progressPercent}%` }}
              />
            </span>
          )}
        </div>
      </button>

      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${title}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="absolute right-2 top-2 inline-flex h-8 w-8 items-center justify-center rounded-full bg-black/65 text-white backdrop-blur-md transition-colors hover:bg-black/85 active:scale-95"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export default LandscapeCard;
