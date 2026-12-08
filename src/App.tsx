import { useEffect, useState, type ReactNode } from 'react';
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

function TabIcon({ id }: { id: TabId }) {
  const common = {
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    viewBox: '0 0 24 24',
    className: 'h-6 w-6',
    'aria-hidden': true,
  };
  switch (id) {
    case 'home':
      return (
        <svg {...common}>
          <path d="M4 11.5 12 4l8 7.5" />
          <path d="M6.5 9v11h11V9" />
        </svg>
      );
    case 'discover':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="m15.5 8.5-2 5-5 2 2-5z" />
        </svg>
      );
    case 'search':
      return (
        <svg {...common}>
          <circle cx="11" cy="11" r="6.5" />
          <path d="m20 20-4.3-4.3" />
        </svg>
      );
    case 'library':
      return (
        <svg {...common}>
          <path d="M6 3.5h12V21l-6-4-6 4z" />
        </svg>
      );
    case 'settings':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3.2" />
          <path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1" />
        </svg>
      );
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

function NavItems({ route, orientation }: { route: Route; orientation: 'bottom' | 'rail' }) {
  const active = activeTab(route);
  return (
    <>
      {TABS.map((tab) => {
        const isActive = tab.id === active;
        const className =
          orientation === 'bottom'
            ? `flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${isActive ? 'text-white' : 'text-zinc-500'}`
            : `flex min-h-[52px] items-center gap-3 rounded-xl px-3 text-sm font-medium ${isActive ? 'bg-white/10 text-white' : 'text-zinc-400 active:text-white'}`;
        return (
          <button
            key={tab.id}
            type="button"
            aria-current={isActive ? 'page' : undefined}
            onClick={() => navigate(tab.path)}
            className={className}
          >
            <TabIcon id={tab.id} />
            <span className={orientation === 'rail' ? 'hidden lg:inline' : undefined}>{tab.label}</span>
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
      <div className="min-h-[100dvh] bg-black text-white">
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

  return (
    <div className="min-h-[100dvh] bg-[#0b0b0f] text-white">
      {/* Desktop/tablet left rail */}
      <nav
        aria-label="Primary"
        className="pt-safe fixed inset-y-0 left-0 z-30 hidden w-[76px] flex-col gap-1 border-r border-white/10 bg-black/60 px-2 py-4 backdrop-blur md:flex lg:w-[208px] lg:px-3"
      >
        <p className="px-3 pb-4 text-lg font-bold tracking-tight">
          <span className="hidden lg:inline">Nuvio</span>
          <span className="lg:hidden">N</span>
        </p>
        <NavItems route={route} orientation="rail" />
      </nav>

      <div className="md:pl-[76px] lg:pl-[208px]">
        <div className="pt-safe">{content}</div>
      </div>

      {!online && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[72px] z-40 flex justify-center px-4 md:bottom-4">
          <p className="rounded-full bg-amber-400 px-4 py-2 text-sm font-semibold text-black shadow-lg">
            You're offline — saved titles and your library still work.
          </p>
        </div>
      )}

      {/* Mobile bottom tab bar */}
      <nav
        aria-label="Primary"
        className="pb-safe fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-white/10 bg-black/85 backdrop-blur md:hidden"
      >
        <NavItems route={route} orientation="bottom" />
      </nav>
      <div className="h-[64px] md:hidden" aria-hidden="true" />
    </div>
  );
}
