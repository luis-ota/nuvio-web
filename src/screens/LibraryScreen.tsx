import { useMemo, useState } from 'react';
import { PosterCard } from '../components/PosterCard';
import {
  getContinueWatching,
  removeFromHistory,
  removeFromList,
  removeProgress,
  useLibrary,
  clearAll,
} from '../lib/library-store';
import { metaPath, navigate } from '../lib/nav';
import { metaIdFromVideoId } from '../lib/streams';

type Tab = 'continue' | 'list' | 'history';

function posterFallback(id: string): string {
  return `https://picsum.photos/seed/${encodeURIComponent(id)}/500/750`;
}

function timeLeft(position: number, duration: number): string {
  const left = Math.max(0, Math.round((duration - position) / 60));
  return left <= 0 ? '' : `${left} min left`;
}

export default function LibraryScreen({ initialTab }: { initialTab?: string }) {
  const library = useLibrary();
  const [tab, setTab] = useState<Tab>(
    initialTab === 'list' || initialTab === 'history' ? initialTab : 'continue',
  );
  const [confirmClear, setConfirmClear] = useState(false);

  const continueWatching = useMemo(() => getContinueWatching(library), [library]);

  const tabs: Array<{ id: Tab; label: string; count: number }> = [
    { id: 'continue', label: 'Continue', count: continueWatching.length },
    { id: 'list', label: 'My List', count: library.myList.length },
    { id: 'history', label: 'History', count: library.history.length },
  ];

  return (
    <main className="px-4 pb-10 pt-4">
      <h1 className="text-2xl font-bold">Library</h1>

      <div className="mt-4 flex gap-2" role="tablist" aria-label="Library sections">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`inline-flex min-h-[44px] items-center rounded-full px-4 text-sm font-medium ring-1 ${
              tab === t.id
                ? 'bg-white text-black ring-white'
                : 'bg-zinc-900 text-zinc-200 ring-white/10'
            }`}
          >
            {t.label}
            <span className={tab === t.id ? 'ml-2 text-xs text-zinc-600' : 'ml-2 text-xs text-zinc-500'}>
              {t.count}
            </span>
          </button>
        ))}
      </div>

      {tab === 'continue' && (
        <section aria-label="Continue watching">
          {continueWatching.length === 0 ? (
            <EmptyState
              title="Nothing in progress"
              body="Titles you start watching will show up here with your place saved — on this device."
            />
          ) : (
            <div className="mt-5 flex flex-wrap gap-3">
              {continueWatching.map((entry) => (
                <div key={entry.id} className="relative">
                  <PosterCard
                    id={entry.id}
                    title={entry.title ?? entry.id}
                    posterUrl={entry.poster ?? posterFallback(entry.id)}
                    progress={entry.duration > 0 ? entry.position / entry.duration : 0}
                    onSelect={() =>
                      navigate(metaPath(entry.type ?? 'movie', metaIdFromVideoId(entry.id)))
                    }
                  />
                  <p className="mt-1 w-[128px] text-xs text-zinc-400 sm:w-[148px]">
                    {timeLeft(entry.position, entry.duration)}
                  </p>
                  <RemoveButton label={`Remove ${entry.title ?? 'title'} from Continue Watching`} onClick={() => removeProgress(entry.id)} />
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'list' && (
        <section aria-label="My List">
          {library.myList.length === 0 ? (
            <EmptyState
              title="Your list is empty"
              body="Open a title and tap “+ My List” to keep it here for later."
            />
          ) : (
            <div className="mt-5 flex flex-wrap gap-3">
              {library.myList.map((item) => (
                <div key={item.id} className="relative">
                  <PosterCard
                    id={item.id}
                    title={item.title}
                    year={item.year}
                    posterUrl={item.poster ?? posterFallback(item.id)}
                    onSelect={() => navigate(metaPath(item.type ?? 'movie', item.id))}
                  />
                  <RemoveButton label={`Remove ${item.title} from My List`} onClick={() => removeFromList(item.id)} />
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'history' && (
        <section aria-label="Watch history">
          {library.history.length === 0 ? (
            <EmptyState
              title="No history yet"
              body="Titles you play will appear here."
            />
          ) : (
            <div className="mt-5 flex flex-wrap gap-3">
              {library.history.map((item) => (
                <div key={`${item.id}|${item.watchedAt}`} className="relative">
                  <PosterCard
                    id={item.id}
                    title={item.title}
                    year={item.year}
                    posterUrl={item.poster ?? posterFallback(item.id)}
                    onSelect={() => navigate(metaPath(item.type ?? 'movie', item.id))}
                  />
                  <p className="mt-1 w-[128px] text-xs text-zinc-400 sm:w-[148px]">
                    {new Date(item.watchedAt).toLocaleDateString()}
                  </p>
                  <RemoveButton label={`Remove ${item.title} from history`} onClick={() => removeFromHistory(item.id)} />
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {(library.myList.length > 0 || library.history.length > 0 || continueWatching.length > 0) && (
        <div className="mt-10 border-t border-white/10 pt-5">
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
            className={`inline-flex min-h-[48px] items-center rounded-full px-5 text-sm font-medium ring-1 ${
              confirmClear
                ? 'bg-red-500 text-white ring-red-400'
                : 'bg-zinc-900 text-zinc-200 ring-white/10'
            }`}
          >
            {confirmClear ? 'Tap again to erase everything' : 'Clear library'}
          </button>
          <p className="mt-2 text-xs leading-snug text-zinc-500">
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
      onClick={onClick}
      className="absolute right-1 top-1 inline-flex h-[40px] w-[40px] items-center justify-center rounded-full bg-black/70 text-base text-white backdrop-blur active:bg-black"
    >
      ×
    </button>
  );
}

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="mt-8 rounded-2xl border border-white/10 bg-zinc-900 p-4">
      <p className="font-medium">{title}</p>
      <p className="mt-1 text-sm leading-snug text-zinc-400">{body}</p>
    </div>
  );
}
