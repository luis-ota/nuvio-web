import {
  Component,
  Suspense,
  lazy,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import {
  AlertCircle,
  Bookmark,
  Compass,
  Home,
  Loader2,
  RefreshCw,
  Search,
  Settings,
  WifiOff,
} from 'lucide-react';
import { navigate, useRoute, type Route } from './lib/nav';
import HomeScreen from './screens/HomeScreen';

/* Home is the landing route, so it stays in the eager bundle. Every
   other screen is code-split: Rollup emits one async chunk per screen
   and the browser only downloads it on first navigation (or earlier,
   when a tab intent / idle prefetch warms the module cache). The loader
   functions are shared by React.lazy and the prefetcher, so both paths
   resolve to the exact same chunk. */
const loadDiscoverScreen = () => import('./screens/DiscoverScreen');
const loadSearchScreen = () => import('./screens/SearchScreen');
const loadDetailScreen = () => import('./screens/DetailScreen');
const loadPlayerScreen = () => import('./screens/PlayerScreen');
const loadLibraryScreen = () => import('./screens/LibraryScreen');
const loadSettingsScreen = () => import('./screens/SettingsScreen');

const DiscoverScreen = lazy(loadDiscoverScreen);
const SearchScreen = lazy(loadSearchScreen);
const DetailScreen = lazy(loadDetailScreen);
const PlayerScreen = lazy(loadPlayerScreen);
const LibraryScreen = lazy(loadLibraryScreen);
const SettingsScreen = lazy(loadSettingsScreen);

type TabId = 'home' | 'discover' | 'search' | 'library' | 'settings';

const TABS: Array<{ id: TabId; label: string; path: string }> = [
  { id: 'home', label: 'Home', path: '/' },
  { id: 'discover', label: 'Discover', path: '/discover' },
  { id: 'search', label: 'Search', path: '/search' },
  { id: 'library', label: 'Library', path: '/library' },
  { id: 'settings', label: 'Settings', path: '/settings' },
];

/* Intent prefetch for tab screens. Hovering, focusing, or touching a
   tab starts its chunk download a few hundred milliseconds before the
   click lands, so the navigation usually finds the module cached.
   Dynamic import() calls are deduplicated by the browser module map,
   and failures are forgotten so a later navigation can retry. */
const TAB_LOADERS: Partial<Record<TabId, () => Promise<unknown>>> = {
  discover: loadDiscoverScreen,
  search: loadSearchScreen,
  library: loadLibraryScreen,
  settings: loadSettingsScreen,
};

const prefetchedTabs = new Set<TabId>();

function prefetchTab(id: TabId): void {
  const load = TAB_LOADERS[id];
  if (!load || prefetchedTabs.has(id)) return;
  prefetchedTabs.add(id);
  load().catch(() => {
    prefetchedTabs.delete(id);
  });
}

/* Idle prefetch warms the most likely next chunks after first paint.
   Sequential awaits keep radio/contention low, and data-saver or slow
   2G connections skip it entirely (tab intent prefetch still works).
   Settings is deliberately left to tab intent: it is the heaviest
   chunk and the least frequently opened screen. */
async function prefetchOnIdle(): Promise<void> {
  const connection = (
    navigator as Navigator & {
      connection?: { effectiveType?: string; saveData?: boolean };
    }
  ).connection;
  if (
    connection?.saveData ||
    connection?.effectiveType === '2g' ||
    connection?.effectiveType === 'slow-2g'
  ) {
    return;
  }
  const loaders = [
    loadDiscoverScreen,
    loadLibraryScreen,
    loadSearchScreen,
    loadDetailScreen,
    loadPlayerScreen,
  ];
  for (const load of loaders) {
    try {
      await load();
    } catch {
      /* Offline or a stale chunk; navigation will surface the error. */
    }
  }
}

function TabIcon({ id, active }: { id: TabId; active: boolean }) {
  const cls = 'h-5 w-5 transition-transform duration-150';
  const strokeWidth = active ? 2.2 : 1.8;
  switch (id) {
    case 'home':
      return <Home className={cls} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'discover':
      return <Compass className={cls} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'search':
      return <Search className={cls} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'library':
      return <Bookmark className={cls} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'settings':
      return <Settings className={cls} strokeWidth={strokeWidth} aria-hidden="true" />;
  }
}

function activeTab(route: Route): TabId {
  switch (route.name) {
    case 'discover':
      return 'discover';
    case 'search':
      return 'search';
    case 'library':
      return 'library';
    case 'settings':
      return 'settings';
    default:
      return 'home';
  }
}

function NavItems({
  route,
  orientation,
  onPrefetch,
}: {
  route: Route;
  orientation: 'bottom' | 'rail';
  onPrefetch?: (id: TabId) => void;
}) {
  const active = activeTab(route);
  return (
    <>
      {TABS.map((tab) => {
        const isActive = tab.id === active;
        const className =
          orientation === 'bottom'
            ? `flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-full px-1 text-[10px] font-medium transition-colors ${
                isActive
                  ? 'bg-white/10 text-[var(--color-accent)]'
                  : 'text-[var(--color-dim)] hover:text-[var(--color-text)] active:text-[var(--color-text)]'
              }`
            : `flex min-h-[48px] items-center gap-3 rounded-xl px-3 text-sm font-medium transition-colors ${
                isActive
                  ? 'bg-white/10 text-[var(--color-accent)]'
                  : 'text-[var(--color-dim)] hover:bg-white/5 hover:text-[var(--color-text)] active:text-[var(--color-text)]'
              }`;
        const warm = () => onPrefetch?.(tab.id);
        return (
          <button
            key={tab.id}
            type="button"
            aria-current={isActive ? 'page' : undefined}
            onClick={() => navigate(tab.path)}
            onMouseEnter={warm}
            onFocus={warm}
            onTouchStart={warm}
            className={className}
          >
            <TabIcon id={tab.id} active={isActive} />
            <span className={orientation === 'rail' ? 'hidden lg:inline' : undefined}>
              {tab.label}
            </span>
          </button>
        );
      })}
    </>
  );
}

/* --- Route chunk skeletons ----------------------------------------------
   Dimensions mirror each screen's own layout (and, for Detail, its own
   loading skeleton), so swapping skeleton -> screen does not shift. */

function Bar({ className }: { className: string }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse bg-[var(--color-surface)] ${className}`}
    />
  );
}

function TabScreenSkeleton({
  variant,
}: {
  variant: 'discover' | 'search' | 'library';
}) {
  return (
    <main className="px-4 pb-8 pt-safe" aria-label="Loading">
      <span className="sr-only">Loading</span>
      <div className="flex items-center gap-2.5 pt-4" aria-hidden="true">
        <div className="h-6 w-6 animate-pulse rounded-md bg-[var(--color-surface)]" />
        <div className="h-7 w-36 max-w-[45%] animate-pulse rounded-lg bg-[var(--color-surface)]" />
      </div>

      {variant === 'discover' && (
        <>
          <div className="mt-4 flex gap-2 overflow-hidden" aria-hidden="true">
            <div className="h-10 w-32 shrink-0 animate-pulse rounded-full bg-[var(--color-surface)]" />
            <div className="h-10 w-28 shrink-0 animate-pulse rounded-full bg-[var(--color-surface)]" />
            <div className="h-10 w-24 shrink-0 animate-pulse rounded-full bg-[var(--color-surface)]" />
            <div className="h-10 w-28 shrink-0 animate-pulse rounded-full bg-[var(--color-surface)]" />
          </div>
          <div
            className="mt-5 grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6"
            aria-hidden="true"
          >
            {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
              <div key={i} className="min-w-0">
                <div className="aspect-[2/3] animate-pulse rounded-[12px] bg-[var(--color-surface)]" />
                <div className="mt-2 h-3.5 w-3/4 animate-pulse rounded bg-[var(--color-surface)]" />
              </div>
            ))}
          </div>
        </>
      )}

      {variant === 'search' && (
        <>
          <div
            className="mt-4 h-12 w-full animate-pulse rounded-full bg-[var(--color-surface)]"
            aria-hidden="true"
          />
          <div className="mt-6 space-y-3" aria-hidden="true">
            <Bar className="h-4 w-full rounded-lg" />
            <Bar className="h-4 w-5/6 rounded-lg" />
            <Bar className="h-4 w-2/3 rounded-lg" />
            <Bar className="h-4 w-3/4 rounded-lg" />
            <Bar className="h-4 w-1/2 rounded-lg" />
          </div>
        </>
      )}

      {variant === 'library' && (
        <>
          <div
            className="mt-4 grid grid-cols-3 gap-1 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] p-1"
            aria-hidden="true"
          >
            <div className="h-10 animate-pulse rounded-xl bg-[var(--color-surface-2)]" />
            <div className="h-10 animate-pulse rounded-xl bg-[var(--color-surface-2)]" />
            <div className="h-10 animate-pulse rounded-xl bg-[var(--color-surface-2)]" />
          </div>
          <div className="mt-5 space-y-4" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <div key={i}>
                <div className="aspect-[16/9] w-full max-w-md animate-pulse rounded-[12px] bg-[var(--color-surface)]" />
                <div className="mt-2 h-3.5 w-1/3 animate-pulse rounded bg-[var(--color-surface)]" />
              </div>
            ))}
          </div>
        </>
      )}
    </main>
  );
}

function DetailScreenSkeleton() {
  /* Same dimensions as DetailScreen's own loading state: the chunk
     skeleton hands over to the data skeleton with zero layout shift. */
  return (
    <main className="min-h-dvh bg-[var(--color-bg)] pb-safe" aria-label="Loading title">
      <span className="sr-only">Loading title</span>
      <div
        className="h-[44dvh] min-h-[290px] max-h-[460px] animate-pulse bg-[var(--color-surface)]"
        aria-hidden="true"
      />
      <div className="px-4 pb-10 pt-5" aria-hidden="true">
        <div className="h-7 w-2/3 animate-pulse rounded-lg bg-[var(--color-surface)]" />
        <div className="mt-3 h-4 w-1/2 animate-pulse rounded-lg bg-[var(--color-surface)]" />
        <div className="mt-5 flex gap-3">
          <div className="h-[50px] w-36 animate-pulse rounded-2xl bg-[var(--color-surface)]" />
          <div className="h-[50px] w-32 animate-pulse rounded-2xl bg-[var(--color-surface)]" />
        </div>
        <div className="mt-6 h-4 w-full animate-pulse rounded-lg bg-[var(--color-surface)]" />
        <div className="mt-2 h-4 w-5/6 animate-pulse rounded-lg bg-[var(--color-surface)]" />
      </div>
    </main>
  );
}

function SettingsScreenSkeleton() {
  const cardClass =
    'rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-4 sm:p-5';
  return (
    <main
      className="pt-safe pb-nav-safe mx-auto w-full max-w-2xl px-4 md:pb-12"
      aria-label="Loading settings"
    >
      <span className="sr-only">Loading settings</span>
      <div className="pb-2 pt-4" aria-hidden="true">
        <Bar className="h-8 w-36 rounded-lg" />
        <Bar className="mt-2 h-4 w-64 max-w-full rounded-lg" />
      </div>
      <div className="mt-5 space-y-5" aria-hidden="true">
        <div className={cardClass}>
          <Bar className="h-5 w-36 rounded-lg" />
          <Bar className="mt-3 h-3.5 w-full rounded-lg" />
          <Bar className="mt-2 h-3.5 w-2/3 rounded-lg" />
          <div className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-6">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Bar key={i} className="h-[62px] rounded-2xl" />
            ))}
          </div>
        </div>
        <div className={cardClass}>
          <Bar className="h-5 w-44 rounded-lg" />
          <div className="mt-4 space-y-3">
            <Bar className="h-12 w-full rounded-2xl" />
            <Bar className="h-12 w-full rounded-2xl" />
          </div>
        </div>
        <div className={cardClass}>
          <Bar className="h-5 w-32 rounded-lg" />
          <Bar className="mt-3 h-3.5 w-full rounded-lg" />
          <Bar className="mt-2 h-3.5 w-3/4 rounded-lg" />
          <Bar className="mt-4 h-12 w-40 rounded-2xl" />
        </div>
      </div>
    </main>
  );
}

function PlayerScreenSkeleton() {
  /* Full-bleed black stage matching PlayerScreen's container and its
     centered buffering spinner position. */
  return (
    <main className="bg-black text-white select-none" aria-label="Loading player">
      <div className="relative flex h-[100dvh] w-full items-center justify-center overflow-hidden bg-black">
        <span className="sr-only">Loading player</span>
        <Loader2
          className="h-10 w-10 animate-spin text-white/70"
          aria-hidden="true"
        />
      </div>
    </main>
  );
}

function routeFallback(route: Route): ReactNode {
  switch (route.name) {
    case 'discover':
      return <TabScreenSkeleton variant="discover" />;
    case 'search':
      return <TabScreenSkeleton variant="search" />;
    case 'library':
      return <TabScreenSkeleton variant="library" />;
    case 'settings':
      return <SettingsScreenSkeleton />;
    case 'meta':
      return <DetailScreenSkeleton />;
    default:
      return null;
  }
}

/* Chunk-load failure UI. A rejected lazy() promise stays rejected for
   the session (React caches it), so recovery is a full reload, which
   also fetches the newest index.html and chunk URLs after a deploy.
   Home is eager, so "Go home" always works without a reload. The
   boundary is keyed by route from the parent, so navigating to a
   different route remounts it and clears the error state. */
function ChunkErrorFallback({ tone }: { tone: 'player' | 'default' }) {
  if (tone === 'player') {
    return (
      <main className="flex min-h-[100dvh] flex-col items-center justify-center bg-black px-6 text-center text-white">
        <AlertCircle
          className="h-8 w-8 text-[var(--color-error)]"
          aria-hidden="true"
        />
        <p className="mt-4 text-lg font-semibold">Could not load the player</p>
        <p className="mt-2 max-w-sm text-sm leading-snug text-zinc-400">
          The player code failed to load. This can happen after an app update
          or when the connection drops.
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-full bg-[var(--color-accent)] px-6 text-sm font-semibold text-[var(--color-accent-ink)]"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Reload
          </button>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="inline-flex min-h-[48px] items-center rounded-full bg-white/10 px-6 text-sm font-medium text-white ring-1 ring-white/15"
          >
            Go home
          </button>
        </div>
      </main>
    );
  }
  return (
    <main className="flex min-h-[60dvh] flex-col items-center justify-center px-4 pb-8 pt-safe text-center">
      <div className="w-full max-w-md rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-5">
        <AlertCircle
          className="mx-auto h-8 w-8 text-[var(--color-error)]"
          aria-hidden="true"
        />
        <p className="mt-3 font-semibold text-[var(--color-text)]">
          Could not load this screen
        </p>
        <p className="mt-2 text-sm leading-snug text-[var(--color-dim)]">
          The code for this screen failed to load. This can happen after an
          app update or when the connection drops. Reloading gets the
          latest version.
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-full bg-[var(--color-accent)] px-6 text-sm font-semibold text-[var(--color-accent-ink)]"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Reload
          </button>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="inline-flex min-h-[48px] items-center rounded-full bg-white/10 px-6 text-sm font-medium text-white ring-1 ring-white/15"
          >
            Go home
          </button>
        </div>
      </div>
    </main>
  );
}

interface ChunkErrorBoundaryProps {
  tone: 'player' | 'default';
  children: ReactNode;
}

interface ChunkErrorBoundaryState {
  failed: boolean;
}

class ChunkErrorBoundary extends Component<
  ChunkErrorBoundaryProps,
  ChunkErrorBoundaryState
> {
  state: ChunkErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): ChunkErrorBoundaryState {
    return { failed: true };
  }

  render(): ReactNode {
    if (this.state.failed) {
      return <ChunkErrorFallback tone={this.props.tone} />;
    }
    return this.props.children;
  }
}

export default function App() {
  const route = useRoute();
  const [online, setOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );

  useEffect(() => {
    // Lazy: nuvio-sync (1000+ lines) leaves the eager bundle; it is fire-and-
    // forget background sync, so a few ms of chunk fetch cannot block paint.
    void import('./lib/nuvio-sync')
      .then((m) => m.resumeSyncOnLoad())
      .catch(() => undefined);
  }, []);

  const scrollKey =
    route.name === 'meta' ? `meta-${route.type}-${route.id}` : route.name;
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [scrollKey]);

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  /* Warm likely next chunks once the browser is idle, so first
     navigation to Discover/Library/Search/Detail/Player is usually
     instant. Cancelled on unmount; the module cache dedupes any
     overlap with tab intent prefetch. */
  useEffect(() => {
    let idleId: number | undefined;
    let timerId: number | undefined;
    const run = () => {
      void prefetchOnIdle();
    };
    const idleWindow = window as Window & {
      requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
    };
    if (typeof idleWindow.requestIdleCallback === 'function') {
      idleId = idleWindow.requestIdleCallback(run, { timeout: 4000 });
    } else {
      timerId = window.setTimeout(run, 3000);
    }
    return () => {
      if (idleId !== undefined && 'cancelIdleCallback' in window) {
        window.cancelIdleCallback(idleId);
      }
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
    };
  }, []);

  if (route.name === 'player') {
    return (
      <div className="min-h-[100dvh] bg-black text-[var(--color-text)]">
        <ChunkErrorBoundary key="player" tone="player">
          <Suspense fallback={<PlayerScreenSkeleton />}>
            <PlayerScreen />
          </Suspense>
        </ChunkErrorBoundary>
      </div>
    );
  }

  let content: ReactNode;
  switch (route.name) {
    case 'discover':
      content = <DiscoverScreen catKey={route.catKey} />;
      break;
    case 'search':
      content = <SearchScreen initialQuery={route.query ?? ''} />;
      break;
    case 'meta':
      content = <DetailScreen type={route.type} id={route.id} />;
      break;
    case 'library':
      content = <LibraryScreen initialTab={route.tab} />;
      break;
    case 'settings':
      content = <SettingsScreen />;
      break;
    default:
      content = <HomeScreen />;
  }

  const hideMobileTabBar = route.name === 'meta';

  return (
    <div className="min-h-[100dvh] overflow-x-hidden bg-[var(--color-bg)] text-[var(--color-text)]">
      {/* Desktop/tablet left rail */}
      <nav
        aria-label="Primary"
        className="pt-safe fixed inset-y-0 left-0 z-30 hidden w-[76px] flex-col gap-1 border-r border-[var(--color-line)] bg-[var(--color-surface)]/80 px-2 py-4 backdrop-blur-xl md:flex lg:w-[208px] lg:px-3"
      >
        <p className="px-3 pb-4 text-lg font-bold tracking-tight text-[var(--color-text)]">
          <span className="hidden lg:inline">Nuvio</span>
          <span className="lg:hidden">N</span>
        </p>
        <NavItems route={route} orientation="rail" onPrefetch={prefetchTab} />
      </nav>

      <div className="md:pl-[76px] lg:pl-[208px]">
        <div>
          <ChunkErrorBoundary key={scrollKey} tone="default">
            <Suspense fallback={routeFallback(route)}>{content}</Suspense>
          </ChunkErrorBoundary>
        </div>
      </div>

      {!online && (
        <div
          className={`pointer-events-none fixed inset-x-0 z-40 flex justify-center px-4 md:bottom-4 ${
            hideMobileTabBar
              ? 'bottom-[calc(env(safe-area-inset-bottom,0px)+16px)]'
              : 'bottom-[calc(env(safe-area-inset-bottom,0px)+82px)]'
          }`}
        >
          <p className="inline-flex items-center gap-2 rounded-full bg-amber-400 px-4 py-2 text-sm font-semibold text-black shadow-lg">
            <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>You're offline — saved titles and your library still work.</span>
          </p>
        </div>
      )}

      {/* Mobile floating frosted-glass pill tab bar */}
      {!hideMobileTabBar && (
        <>
          <nav
            aria-label="Primary"
            className="nuvio-glass fixed inset-x-4 bottom-[calc(env(safe-area-inset-bottom,0px)+10px)] z-30 grid grid-cols-5 rounded-full px-1.5 py-1 shadow-2xl ring-1 ring-white/10 md:hidden"
          >
            <NavItems route={route} orientation="bottom" onPrefetch={prefetchTab} />
          </nav>
          <div
            className="h-[calc(92px+env(safe-area-inset-bottom,0px))] md:hidden"
            aria-hidden="true"
          />
        </>
      )}
    </div>
  );
}
