import { useEffect, useRef, useState, type ReactNode } from "react";

export interface CatalogRailProps {
  id?: string;
  title: string;
  subtitle?: string;
  /** Render PosterCard (or similar fixed-width cards) as children. */
  children: ReactNode;
  /** When set, "View all" renders as a link. */
  viewAllHref?: string;
  /** When set, "View all" renders as a button. */
  onViewAll?: () => void;
  /** Defaults to "View all". The header link is hidden when neither href nor handler is given. */
  viewAllLabel?: string;
  className?: string;
}

export function CatalogRail({
  id,
  title,
  subtitle,
  children,
  viewAllHref,
  onViewAll,
  viewAllLabel = "View all",
  className = "",
}: CatalogRailProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const update = () => {
      setCanScrollLeft(el.scrollLeft > 4);
      setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
    };

    update();
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    // PosterCard images load lazily and can change scrollWidth after mount.
    const observer = new MutationObserver(update);
    observer.observe(el, { childList: true, subtree: true });

    return () => {
      el.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      observer.disconnect();
    };
  }, [children]);

  const showViewAll = Boolean(viewAllHref || onViewAll);
  const viewAllClassName =
    "inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-full px-2 text-sm font-medium text-zinc-300 outline-none transition active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black";

  return (
    <section aria-label={title} id={id} className={`bg-black ${className}`}>
      <header className="flex items-end justify-between gap-3 px-4 pb-1 pt-4 sm:px-6">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold leading-6 text-white sm:text-lg">
            {title}
          </h2>
          {subtitle && (
            <p className="truncate text-xs leading-4 text-zinc-400">{subtitle}</p>
          )}
        </div>

        {showViewAll &&
          (viewAllHref ? (
            <a href={viewAllHref} className={viewAllClassName}>
              {viewAllLabel}
              <span aria-hidden="true">›</span>
            </a>
          ) : (
            <button type="button" onClick={onViewAll} className={viewAllClassName}>
              {viewAllLabel}
              <span aria-hidden="true">›</span>
            </button>
          ))}
      </header>

      <div className="relative">
        {/*Edge fades — fade colour must match the page background (black here).*/}
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-y-0 left-0 z-10 w-8 bg-gradient-to-r from-black to-transparent transition-opacity duration-200 ${
            canScrollLeft ? "opacity-100" : "opacity-0"
          }`}
        />
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-y-0 right-0 z-10 w-8 bg-gradient-to-l from-black to-transparent transition-opacity duration-200 ${
            canScrollRight ? "opacity-100" : "opacity-0"
          }`}
        />

        <div
          ref={scrollRef}
          className="-mx-0 flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-smooth px-4 pb-3 pt-1 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden sm:px-6"
        >
          {children}
        </div>
      </div>
    </section>
  );
}

export default CatalogRail;
