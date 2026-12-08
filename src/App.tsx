import { useEffect, useState, type ReactNode } from 'react';
import {
  Bookmark,
  Compass,
  Home,
  Search,
  Settings,
  WifiOff,
} from 'lucide-react';
import { navigate, useRoute, type Route } from './lib/nav';
import { resumeSyncOnLoad } from './lib/nuvio-sync';
import HomeScreen from './screens/HomeScreen';
import DiscoverScreen from './screens/DiscoverScreen';
import SearchScreen from './screens/SearchScreen';
import DetailScreen from './screens/DetailScreen';
import PlayerScreen from './screens/PlayerScreen';
import LibraryScreen from './screens/LibraryScreen';
import SettingsScreen from './screens/SettingsScreen';

type TabId = 'home' | 'discover' | 'search' | 'library' | 'settings';

const TABS: Array<{ id: TabId; label: string; path: string }> = [
  { id: 'home', label: 'Home', path: '/' },
  { id: 'discover', label: 'Discover', path: '/discover' },
  { id: 'search', label: 'Search', path: '/search' },
  { id: 'library', label: 'Library', path: '/library' },
  { id: 'settings', label: 'Settings', path: '/settings' },
];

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
}: {
  route: Route;
  orientation: 'bottom' | 'rail';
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
        return (
          <button
            key={tab.id}
            type="button"
            aria-current={isActive ? 'page' : undefined}
            onClick={() => navigate(tab.path)}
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

export default function App() {
  const route = useRoute();
  const [online, setOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );

  useEffect(() => {
    resumeSyncOnLoad();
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

  if (route.name === 'player') {
    return (
      <div className="min-h-[100dvh] bg-black text-[var(--color-text)]">
        <PlayerScreen />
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
        <NavItems route={route} orientation="rail" />
      </nav>

      <div className="md:pl-[76px] lg:pl-[208px]">
        <div>{content}</div>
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
            <NavItems route={route} orientation="bottom" />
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
