import { useMemo, useState, type ReactNode } from 'react';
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
import { metaPath, navigate } from '../lib/nav';
import { metaIdFromVideoId } from '../lib/streams';

type Tab = 'continue' | 'list' | 'history';
type MediaFilter = 'all' | 'movie' | 'series';

function posterFallback(id: string): string {
  return `https://picsum.photos/seed/${encodeURIComponent(id)}/500/750`;
}

function timeLeft(position: number, duration: number): string {
  const left = Math.max(0, Math.round((duration - position) / 60));
  return left <= 0 ? '' : `${left}m left`;
}

export default function LibraryScreen({ initialTab }: { initialTab?: string }) {
  const library = useLibrary();
  const [tab, setTab] = useState<Tab>(
    initialTab === 'list' || initialTab === 'history' ? initialTab : 'continue',
  );
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>('all');
  const [confirmClear, setConfirmClear] = useState(false);

  const continueWatching = useMemo(() => getContinueWatching(library), [library]);

  const filteredContinue = useMemo(
    () =>
      mediaFilter === 'all'
        ? continueWatching
        : continueWatching.filter((e) => (e.type ?? 'movie') === mediaFilter),
    [continueWatching, mediaFilter],
  );

  const filteredList = useMemo(
    () =>
      mediaFilter === 'all'
        ? library.myList
        : library.myList.filter((i) => (i.type ?? 'movie') === mediaFilter),
    [library.myList, mediaFilter],
  );

  const filteredHistory = useMemo(
    () =>
      mediaFilter === 'all'
        ? library.history
        : library.history.filter((i) => (i.type ?? 'movie') === mediaFilter),
    [library.history, mediaFilter],
  );

  const tabs: Array<{ id: Tab; label: string; count: number }> = [
    { id: 'continue', label: 'Continue', count: filteredContinue.length },
    { id: 'list', label: 'My List', count: filteredList.length },
    { id: 'history', label: 'History', count: filteredHistory.length },
  ];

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
        {tabs.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.id)}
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
                {t.count}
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
        {(
          [
            ['all', 'All'],
            ['movie', 'Movies'],
            ['series', 'Series'],
          ] as Array<[MediaFilter, string]>
        ).map(([value, label]) => {
          const active = mediaFilter === value;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={active}
              onClick={() => setMediaFilter(value)}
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
          {filteredContinue.length === 0 ? (
            <EmptyState
              icon={<PlayCircle className="h-8 w-8 text-[var(--color-dim)]" aria-hidden="true" />}
              title="Nothing in progress"
              body="Titles you start watching will appear here with your playback position saved."
            />
          ) : (
            <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {filteredContinue.map((entry) => {
                const epLabel =
                  entry.season && entry.episode
                    ? `S${entry.season} E${entry.episode}`
                    : '';
                const remaining = timeLeft(entry.position, entry.duration);
                const subtitle = [epLabel, remaining].filter(Boolean).join(' · ');
                return (
                  <LandscapeCard
                    key={entry.id}
                    id={entry.id}
                    title={entry.title ?? entry.id}
                    subtitle={subtitle || undefined}
                    imageUrl={entry.poster ?? posterFallback(entry.id)}
                    progress={entry.duration > 0 ? entry.position / entry.duration : 0}
                    onSelect={() =>
                      navigate(
                        metaPath(entry.type ?? 'movie', metaIdFromVideoId(entry.id)),
                      )
                    }
                    onRemove={() => removeProgress(entry.id)}
                  />
                );
              })}
            </div>
          )}
        </section>
      )}

      {tab === 'list' && (
        <section aria-label="My List">
          {filteredList.length === 0 ? (
            <EmptyState
              icon={<Bookmark className="h-8 w-8 text-[var(--color-dim)]" aria-hidden="true" />}
              title="Your list is empty"
              body="Open any title and tap My List to save it here for later."
            />
          ) : (
            <div className="mt-5 grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
              {filteredList.map((item) => (
                <div key={item.id} className="relative min-w-0">
                  <PosterCard
                    id={item.id}
                    layout="grid"
                    title={item.title}
                    year={item.year}
                    posterUrl={item.poster ?? posterFallback(item.id)}
                    onSelect={() => navigate(metaPath(item.type ?? 'movie', item.id))}
                  />
                  <RemoveButton
                    label={`Remove ${item.title} from My List`}
                    onClick={() => removeFromList(item.id)}
                  />
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'history' && (
        <section aria-label="Watch history">
          {filteredHistory.length === 0 ? (
            <EmptyState
              icon={<Clock className="h-8 w-8 text-[var(--color-dim)]" aria-hidden="true" />}
              title="No watch history yet"
              body="Titles you play will appear here so you can easily revisit them."
            />
          ) : (
            <div className="mt-5 grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
              {filteredHistory.map((item) => (
                <div key={`${item.id}|${item.watchedAt}`} className="relative min-w-0">
                  <PosterCard
                    id={item.id}
                    layout="grid"
                    title={item.title}
                    year={new Date(item.watchedAt).toLocaleDateString()}
                    posterUrl={item.poster ?? posterFallback(item.id)}
                    onSelect={() => navigate(metaPath(item.type ?? 'movie', item.id))}
                  />
                  <RemoveButton
                    label={`Remove ${item.title} from history`}
                    onClick={() => removeFromHistory(item.id)}
                  />
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {(library.myList.length > 0 ||
        library.history.length > 0 ||
        continueWatching.length > 0) && (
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
