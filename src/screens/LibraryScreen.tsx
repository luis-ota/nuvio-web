import { memo, useMemo, useState, type ReactNode } from 'react';
import { Bookmark, Clock, Compass, PlayCircle, Trash2, X } from 'lucide-react';
import { LandscapeCard } from '../components/LandscapeCard';
import { PosterCard } from '../components/PosterCard';
import {
  clearAll,
  getContinueWatching,
  removeFromHistory,
  removeFromList,
  removeProgress,
  useLibrary,
} from '../lib/library-store';
import type { HistoryItem, LibraryItem, ProgressEntry } from '../lib/library-store';
import { metaPath, navigate } from '../lib/nav';
import { metaIdFromVideoId } from '../lib/streams';

type Tab = 'continue' | 'list' | 'history';
type MediaFilter = 'all' | 'movie' | 'series';

// Incremental reveal caps: only the first page of cards is mounted on
// first paint (and after every tab/filter switch); "Show more" appends
// one page at a time. With 500+ saved items this avoids mounting,
// laying out, and creating image elements for the whole collection.
const CONTINUE_PAGE_SIZE = 12;
const POSTER_PAGE_SIZE = 24;
const PAGE_SIZES: Record<Tab, number> = {
  continue: CONTINUE_PAGE_SIZE,
  list: POSTER_PAGE_SIZE,
  history: POSTER_PAGE_SIZE,
};

// Shared empty results for inactive tabs so gating a filtered list by
// tab never allocates a fresh array (and memos stay referentially stable).
const EMPTY_PROGRESS: ProgressEntry[] = [];
const EMPTY_LIST: LibraryItem[] = [];
const EMPTY_HISTORY: HistoryItem[] = [];

const TAB_META: Array<{ id: Tab; label: string }> = [
  { id: 'continue', label: 'Continue' },
  { id: 'list', label: 'My List' },
  { id: 'history', label: 'History' },
];

const MEDIA_FILTERS: Array<[MediaFilter, string]> = [
  ['all', 'All'],
  ['movie', 'Movies'],
  ['series', 'Series'],
];

interface ContinueViewModel {
  id: string;
  title: string;
  subtitle?: string;
  imageUrl: string;
  progress: number;
  type?: string;
}

interface PosterViewModel {
  id: string;
  title: string;
  year?: string | number;
  posterUrl: string;
  type?: string;
}

interface HistoryViewModel extends PosterViewModel {
  watchedAt: number;
}

function posterFallback(id: string): string {
  return `https://picsum.photos/seed/${encodeURIComponent(id)}/500/750`;
}

function timeLeft(position: number, duration: number): string {
  const left = Math.max(0, Math.round((duration - position) / 60));
  return left <= 0 ? '' : `${left}m left`;
}

// Locale date formatting is comparatively expensive, and revealing a
// new page rebuilds view models for previously shown rows. Cache labels
// by timestamp (bounded, cleared when full) so old rows are cache hits
// and only the newly revealed page pays for Intl formatting.
const dateLabelCache = new Map<number, string>();

function historyDateLabel(watchedAt: number): string {
  const cached = dateLabelCache.get(watchedAt);
  if (cached !== undefined) return cached;
  const label = new Date(watchedAt).toLocaleDateString();
  if (dateLabelCache.size >= 1024) dateLabelCache.clear();
  dateLabelCache.set(watchedAt, label);
  return label;
}

// Memoized card wrappers: they take only primitive props, so when the
// parent re-renders (revealing another page, toggling clear-confirm)
// already-visible cards bail out instead of re-rendering PosterCard /
// LandscapeCard. The per-card closures are created inside the wrapper,
// so a bail-out also keeps them stable.
const ContinueItem = memo(function ContinueItem({
  id,
  title,
  subtitle,
  imageUrl,
  progress,
  type,
}: ContinueViewModel) {
  return (
    <LandscapeCard
      id={id}
      title={title}
      subtitle={subtitle}
      imageUrl={imageUrl}
      progress={progress}
      onSelect={() =>
        navigate(metaPath(type ?? 'movie', metaIdFromVideoId(id)))
      }
      onRemove={() => removeProgress(id)}
    />
  );
});

const PosterGridItem = memo(function PosterGridItem({
  id,
  title,
  year,
  posterUrl,
  type,
  removeKind,
}: PosterViewModel & { removeKind: 'list' | 'history' }) {
  return (
    <div className="relative min-w-0">
      <PosterCard
        id={id}
        layout="grid"
        title={title}
        year={year}
        posterUrl={posterUrl}
        onSelect={() => navigate(metaPath(type ?? 'movie', id))}
      />
      <RemoveButton
        label={
          removeKind === 'list'
            ? `Remove ${title} from My List`
            : `Remove ${title} from history`
        }
        onClick={() =>
          removeKind === 'list' ? removeFromList(id) : removeFromHistory(id)
        }
      />
    </div>
  );
});

export default function LibraryScreen({ initialTab }: { initialTab?: string }) {
  const { myList, history, progress } = useLibrary();
  const initial: Tab =
    initialTab === 'list' || initialTab === 'history' ? initialTab : 'continue';
  const [tab, setTab] = useState<Tab>(initial);
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>('all');
  const [confirmClear, setConfirmClear] = useState(false);
  // Cards revealed for the active tab. Reset on tab/filter switches so a
  // switch mounts only one page instead of rebuilding a fully expanded
  // list; slicing below always clamps this against the current total.
  const [visibleCount, setVisibleCount] = useState(() => PAGE_SIZES[initial]);

  const selectTab = (nextTab: Tab) => {
    if (nextTab === tab) return;
    setTab(nextTab);
    setVisibleCount(PAGE_SIZES[nextTab]);
  };

  const selectMediaFilter = (nextFilter: MediaFilter) => {
    if (nextFilter === mediaFilter) return;
    setMediaFilter(nextFilter);
    setVisibleCount(PAGE_SIZES[tab]);
  };

  const revealMore = () =>
    setVisibleCount((count) => count + PAGE_SIZES[tab]);

  // Depend on `progress` alone (not the whole library object): adding to
  // My List or history must not re-run the filter+sort over progress.
  const continueWatching = useMemo(
    () =>
      getContinueWatching({
        myList: EMPTY_LIST,
        history: EMPTY_HISTORY,
        progress,
      }),
    [progress],
  );

  // Tab badge counts in one allocation-free pass. Only matching is
  // counted here; the filtered arrays themselves are built solely for
  // the active tab below, so switching tabs or filters never rebuilds
  // the two hidden collections.
  const counts = useMemo(() => {
    const matches = (type?: string) =>
      mediaFilter === 'all' || (type ?? 'movie') === mediaFilter;
    let continueCount = 0;
    let listCount = 0;
    let historyCount = 0;
    for (const entry of continueWatching) {
      if (matches(entry.type)) continueCount += 1;
    }
    for (const item of myList) {
      if (matches(item.type)) listCount += 1;
    }
    for (const item of history) {
      if (matches(item.type)) historyCount += 1;
    }
    return { continue: continueCount, list: listCount, history: historyCount };
  }, [continueWatching, myList, history, mediaFilter]);

  const filteredContinue = useMemo(
    () =>
      tab !== 'continue'
        ? EMPTY_PROGRESS
        : mediaFilter === 'all'
          ? continueWatching
          : continueWatching.filter((e) => (e.type ?? 'movie') === mediaFilter),
    [tab, continueWatching, mediaFilter],
  );

  const filteredList = useMemo(
    () =>
      tab !== 'list'
        ? EMPTY_LIST
        : mediaFilter === 'all'
          ? myList
          : myList.filter((i) => (i.type ?? 'movie') === mediaFilter),
    [tab, myList, mediaFilter],
  );

  const filteredHistory = useMemo(
    () =>
      tab !== 'history'
        ? EMPTY_HISTORY
        : mediaFilter === 'all'
          ? history
          : history.filter((i) => (i.type ?? 'movie') === mediaFilter),
    [tab, history, mediaFilter],
  );

  // Visible-page view models: subtitles, poster fallbacks, and (for
  // history) locale date labels are computed only for the revealed
  // slice and memoized, instead of for every item on every render.
  // History previously ran toLocaleDateString() once per item per render.
  const visibleContinue = useMemo(
    (): ContinueViewModel[] =>
      filteredContinue.slice(0, visibleCount).map((entry) => {
        const epLabel =
          entry.season && entry.episode
            ? `S${entry.season} E${entry.episode}`
            : '';
        const remaining = timeLeft(entry.position, entry.duration);
        const subtitle = [epLabel, remaining].filter(Boolean).join(' · ');
        return {
          id: entry.id,
          title: entry.title ?? entry.id,
          subtitle: subtitle || undefined,
          imageUrl: entry.poster ?? posterFallback(entry.id),
          progress: entry.duration > 0 ? entry.position / entry.duration : 0,
          type: entry.type,
        };
      }),
    [filteredContinue, visibleCount],
  );

  const visibleList = useMemo(
    (): PosterViewModel[] =>
      filteredList.slice(0, visibleCount).map((item) => ({
        id: item.id,
        title: item.title,
        year: item.year,
        posterUrl: item.poster ?? posterFallback(item.id),
        type: item.type,
      })),
    [filteredList, visibleCount],
  );

  const visibleHistory = useMemo(
    (): HistoryViewModel[] =>
      filteredHistory.slice(0, visibleCount).map((item) => ({
        id: item.id,
        title: item.title,
        year: historyDateLabel(item.watchedAt),
        posterUrl: item.poster ?? posterFallback(item.id),
        type: item.type,
        watchedAt: item.watchedAt,
      })),
    [filteredHistory, visibleCount],
  );

  const activeTotal = counts[tab];
  const hasAnyLibrary =
    myList.length > 0 || history.length > 0 || continueWatching.length > 0;

  return (
    <main className="px-4 pb-8 pt-safe">
      <header className="flex items-center gap-2.5 pt-4">
        <Bookmark className="h-6 w-6 text-[var(--color-accent)]" aria-hidden="true" />
        <h1 className="text-2xl font-bold tracking-tight text-[var(--color-text)]">
          Library
        </h1>
      </header>

      {/* Segmented pill tabs */}
      <div
        className="mt-4 grid grid-cols-3 gap-1 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] p-1"
        role="tablist"
        aria-label="Library sections"
      >
        {TAB_META.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => selectTab(t.id)}
              className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-2 text-sm font-medium transition ${
                active
                  ? 'bg-[var(--color-accent)] text-[var(--color-accent-ink)] shadow-sm'
                  : 'text-[var(--color-dim)] hover:text-[var(--color-text)]'
              }`}
            >
              <span>{t.label}</span>
              <span
                className={
                  active
                    ? 'text-xs font-semibold opacity-75'
                    : 'text-xs text-[var(--color-dim)]/80'
                }
              >
                {counts[t.id]}
              </span>
            </button>
          );
        })}
      </div>

      {/* Media type filter chips */}
      <div
        className="mt-3 flex gap-2"
        role="group"
        aria-label="Filter by media type"
      >
        {MEDIA_FILTERS.map(([value, label]) => {
          const active = mediaFilter === value;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={active}
              onClick={() => selectMediaFilter(value)}
              className={`inline-flex min-h-[34px] items-center rounded-full border px-3.5 text-xs font-medium transition ${
                active
                  ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/15 text-[var(--color-text)]'
                  : 'border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-dim)]'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {tab === 'continue' && (
        <section aria-label="Continue watching">
          {counts.continue === 0 ? (
            <EmptyState
              icon={<PlayCircle className="h-8 w-8 text-[var(--color-dim)]" aria-hidden="true" />}
              title="Nothing in progress"
              body="Titles you start watching will appear here with your playback position saved."
            />
          ) : (
            <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {visibleContinue.map((entry) => (
                <ContinueItem key={entry.id} {...entry} />
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'list' && (
        <section aria-label="My List">
          {counts.list === 0 ? (
            <EmptyState
              icon={<Bookmark className="h-8 w-8 text-[var(--color-dim)]" aria-hidden="true" />}
              title="Your list is empty"
              body="Open any title and tap My List to save it here for later."
            />
          ) : (
            <div className="mt-5 grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
              {visibleList.map((item) => (
                <PosterGridItem key={item.id} {...item} removeKind="list" />
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'history' && (
        <section aria-label="Watch history">
          {counts.history === 0 ? (
            <EmptyState
              icon={<Clock className="h-8 w-8 text-[var(--color-dim)]" aria-hidden="true" />}
              title="No watch history yet"
              body="Titles you play will appear here so you can easily revisit them."
            />
          ) : (
            <div className="mt-5 grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
              {visibleHistory.map(({ watchedAt, ...item }) => (
                <PosterGridItem
                  key={`${item.id}|${watchedAt}`}
                  {...item}
                  removeKind="history"
                />
              ))}
            </div>
          )}
        </section>
      )}

      {activeTotal > visibleCount && (
        <div className="mt-6 flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={revealMore}
            className="inline-flex min-h-[44px] items-center justify-center rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] px-5 text-sm font-medium text-[var(--color-text)] transition hover:border-[var(--color-accent)] active:scale-[0.98]"
          >
            Show more ({activeTotal - visibleCount} remaining)
          </button>
          <p className="text-xs text-[var(--color-dim)]">
            Showing {Math.min(visibleCount, activeTotal)} of {activeTotal}
          </p>
        </div>
      )}

      {hasAnyLibrary && (
        <div className="mt-10 border-t border-[var(--color-line)] pt-5">
          <button
            type="button"
            onClick={() => {
              if (confirmClear) {
                clearAll();
                setConfirmClear(false);
              } else {
                setConfirmClear(true);
              }
            }}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-2xl border px-4 text-sm font-medium transition ${
              confirmClear
                ? 'border-transparent bg-[var(--color-error)] text-black'
                : 'border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-text)]'
            }`}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            {confirmClear ? 'Tap again to erase everything' : 'Clear library'}
          </button>
          <p className="mt-2 text-xs leading-snug text-[var(--color-dim)]">
            This erases My List, history, and watch progress stored on this device only.
          </p>
        </div>
      )}
    </main>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="absolute right-1.5 top-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white ring-1 ring-white/15 backdrop-blur-md transition hover:bg-black/90 active:scale-95"
    >
      <X className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );
}

function EmptyState({
  icon,
  title,
  body,
}: {
  icon: ReactNode;
  title: string;
  body: string;
}) {
  return (
    <div className="mt-8 flex flex-col items-center rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-6 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-surface-2)]">
        {icon}
      </div>
      <p className="mt-4 font-semibold text-[var(--color-text)]">{title}</p>
      <p className="mt-1.5 max-w-xs text-sm leading-snug text-[var(--color-dim)]">{body}</p>
      <button
        type="button"
        onClick={() => navigate('/discover')}
        className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-2xl bg-[var(--color-accent)] px-5 text-sm font-semibold text-[var(--color-accent-ink)] transition active:scale-[0.98]"
      >
        <Compass className="h-4 w-4" aria-hidden="true" />
        Browse Discover
      </button>
    </div>
  );
}
