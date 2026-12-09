import {
  Children,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ChevronRight } from 'lucide-react';

export interface CatalogRailProps {
  id?: string;
  title: string;
  subtitle?: string;
  /** Render PosterCard or LandscapeCard as children. */
  children: ReactNode;
  /** When set, "View all" renders as a link. */
  viewAllHref?: string;
  /** When set, "View all" renders as a button. */
  onViewAll?: () => void;
  /** Defaults to "View all". The header link is hidden when neither href nor handler is given. */
  viewAllLabel?: string;
  className?: string;
  /**
   * Card shape rendered as children, used only to size the placeholder
   * shown before the rail body mounts near the viewport. Defaults to
   * "poster". Pass "landscape" for 16:9 cards (e.g. Continue Watching).
   */
  placeholderVariant?: 'poster' | 'landscape';
}

/** Mount the rail body this many pixels before it enters the viewport. */
const ACTIVATION_MARGIN_PX = 600;

const VIEW_ALL_CLASS_NAME =
  'inline-flex min-h-[44px] shrink-0 items-center gap-0.5 rounded-full px-2 text-sm font-medium text-[var(--color-dim)] outline-none transition hover:text-[var(--color-text)] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-bg)]';

/*
 * Deferred-body placeholder heights: scroll container padding (pt-1 + pb-3)
 * plus card height. Poster rail cards are 128px (sm: 148px) wide at 2/3
 * aspect with title + year text below; landscape rail cards are 240px
 * (sm: 272px) wide at 16/9 with overlay text. Keep in sync with
 * PosterCard / LandscapeCard rail widths.
 */
const PLACEHOLDER_HEIGHT_CLASS: Record<
  NonNullable<CatalogRailProps['placeholderVariant']>,
  string
> = {
  poster: 'h-[254px] sm:h-[284px]',
  landscape: 'h-[151px] sm:h-[169px]',
};

interface CatalogRailHeaderProps {
  title: string;
  subtitle?: string;
  viewAllHref?: string;
  onViewAll?: () => void;
  viewAllLabel: string;
}

/*
 * Memoized so scroll-edge state flips in the rail body do not re-render
 * the title / view-all row. Props are primitives plus the view-all
 * handler, so the default shallow comparison is safe here.
 */
const CatalogRailHeader = memo(function CatalogRailHeader({
  title,
  subtitle,
  viewAllHref,
  onViewAll,
  viewAllLabel,
}: CatalogRailHeaderProps) {
  const showViewAll = Boolean(viewAllHref || onViewAll);

  return (
    <header className="flex items-end justify-between gap-3 px-4 pb-1 pt-4 sm:px-6">
      <div className="min-w-0">
        <h2 className="truncate text-base font-semibold leading-6 text-[var(--color-text)] sm:text-lg">
          {title}
        </h2>
        {subtitle && (
          <p className="truncate text-xs leading-4 text-[var(--color-dim)]">
            {subtitle}
          </p>
        )}
      </div>

      {showViewAll &&
        (viewAllHref ? (
          <a href={viewAllHref} className={VIEW_ALL_CLASS_NAME}>
            {viewAllLabel}
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </a>
        ) : (
          <button type="button" onClick={onViewAll} className={VIEW_ALL_CLASS_NAME}>
            {viewAllLabel}
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        ))}
    </header>
  );
});

function CatalogRailComponent({
  id,
  title,
  subtitle,
  children,
  viewAllHref,
  onViewAll,
  viewAllLabel = 'View all',
  className = '',
  placeholderVariant = 'poster',
}: CatalogRailProps) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Last published edge flags, so scroll handling only sets state (and
  // re-renders the rail) when an edge actually flips.
  const canScrollLeftRef = useRef(false);
  const canScrollRightRef = useRef(false);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  // Latched once the rail body mounts; never unmounts again so horizontal
  // scroll position and decoded images survive scrolling away.
  const [isBodyActive, setIsBodyActive] = useState(false);

  const activateBody = useCallback(() => {
    setIsBodyActive(true);
  }, []);

  /*
   * Empty rails (no cards yet) render their body immediately instead of a
   * full-height placeholder. PosterCard/LandscapeCard keep their own
   * native lazy images; deferring here avoids mounting and decoding
   * every poster in every below-the-fold rail up front.
   */
  const hasChildren = Children.count(children) > 0;
  const showBody = isBodyActive || !hasChildren;

  /*
   * Rails already near the viewport on first mount activate in a layout
   * effect, so above-the-fold rails mount before first paint instead of
   * flashing the placeholder for one frame.
   */
  useLayoutEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (
      rect.bottom >= -ACTIVATION_MARGIN_PX &&
      rect.top <= window.innerHeight + ACTIVATION_MARGIN_PX
    ) {
      activateBody();
    }
  }, [activateBody]);

  useEffect(() => {
    if (isBodyActive) return;
    const el = sectionRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      activateBody();
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          activateBody();
        }
      },
      { rootMargin: `${ACTIVATION_MARGIN_PX}px 0px` },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [activateBody, isBodyActive]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !showBody) return;

    let frame = 0;
    const update = () => {
      frame = 0;
      const nextCanScrollLeft = el.scrollLeft > 4;
      const nextCanScrollRight =
        el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
      if (nextCanScrollLeft !== canScrollLeftRef.current) {
        canScrollLeftRef.current = nextCanScrollLeft;
        setCanScrollLeft(nextCanScrollLeft);
      }
      if (nextCanScrollRight !== canScrollRightRef.current) {
        canScrollRightRef.current = nextCanScrollRight;
        setCanScrollRight(nextCanScrollRight);
      }
    };
    // Coalesce scroll/resize bursts into one read per frame.
    const schedule = () => {
      if (frame === 0) {
        frame = requestAnimationFrame(update);
      }
    };

    update();
    el.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });

    /*
     * Rail card widths are fixed, so scrollWidth is stable once mounted;
     * watching the container and its cards with ResizeObserver covers
     * resizes without a subtree MutationObserver firing on every image
     * load or error fallback.
     */
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(schedule);
      resizeObserver.observe(el);
      for (const child of Array.from(el.children)) {
        resizeObserver.observe(child);
      }
    }

    return () => {
      if (frame !== 0) {
        cancelAnimationFrame(frame);
      }
      el.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      resizeObserver?.disconnect();
    };
  }, [children, showBody]);

  return (
    <section
      ref={sectionRef}
      aria-label={title}
      id={id}
      // Keyboard users reach the header before any poster; focusing it
      // mounts the deferred body so posters join the tab order.
      onFocus={activateBody}
      className={`bg-transparent ${className}`}
    >
      <CatalogRailHeader
        title={title}
        subtitle={subtitle}
        viewAllHref={viewAllHref}
        onViewAll={onViewAll}
        viewAllLabel={viewAllLabel}
      />

      {showBody ? (
        <div className="relative">
          {/* Edge fades - fade colour matches the page background. */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-y-0 left-0 z-10 w-8 bg-gradient-to-r from-[var(--color-bg)] to-transparent transition-opacity duration-200 ${
              canScrollLeft ? 'opacity-100' : 'opacity-0'
            }`}
          />
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-y-0 right-0 z-10 w-8 bg-gradient-to-l from-[var(--color-bg)] to-transparent transition-opacity duration-200 ${
              canScrollRight ? 'opacity-100' : 'opacity-0'
            }`}
          />

          {/*
           * contain: layout paint keeps this scroller's layout and paint
           * work out of the page; overscroll-x-contain stops horizontal
           * chaining; -webkit-overflow-scrolling keeps momentum scroll
           * on older iOS. No arrow buttons exist in this rail, so there
           * are no click handlers to keep passive - scrolling itself is
           * handled by the passive listener above.
           */}
          <div
            ref={scrollRef}
            className="no-scrollbar flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-smooth overscroll-x-contain px-4 pb-3 pt-1 [-webkit-overflow-scrolling:touch] [contain:layout_paint] sm:px-6"
          >
            {children}
          </div>
        </div>
      ) : (
        <div
          aria-hidden="true"
          className={`overflow-hidden ${PLACEHOLDER_HEIGHT_CLASS[placeholderVariant]}`}
        >
          <div className="flex gap-3 px-4 pt-1 sm:px-6">
            {placeholderVariant === 'landscape'
              ? [0, 1].map((i) => (
                  <div
                    key={i}
                    className="aspect-video w-[240px] shrink-0 rounded-[12px] bg-[var(--color-surface-2)] sm:w-[272px]"
                  />
                ))
              : [0, 1, 2].map((i) => (
                  <div key={i} className="w-[128px] shrink-0 sm:w-[148px]">
                    <div className="aspect-[2/3] rounded-[12px] bg-[var(--color-surface-2)]" />
                    <div className="mt-2 h-5 w-3/4 rounded bg-[var(--color-surface-2)]" />
                    <div className="mt-0.5 h-4 w-1/2 rounded bg-[var(--color-surface-2)]" />
                  </div>
                ))}
          </div>
        </div>
      )}
    </section>
  );
}

/*
 * Default shallow memo: a new `children` element tree from the parent is
 * the invalidation signal. A custom props comparison cannot safely prove
 * poster props (URLs, progress, handlers) are unchanged, so none is used.
 */
export const CatalogRail = memo(CatalogRailComponent);

export default CatalogRail;
