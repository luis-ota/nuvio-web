import { useEffect, useRef, useState } from 'react';
import {
  fetchManifest,
  getProxyTemplate,
  normalizeManifestUrl,
  setProxyTemplate,
} from '../lib/addon-client';
import {
  addAddon,
  removeAddon,
  setAddonEnabled,
  useAddons,
} from '../lib/addon-store';
import { isIOS, isStandalone } from '../lib/ios-install';
import {
  clearAll,
  exportJSON,
  importJSON,
} from '../lib/library-store';
import { navigate } from '../lib/nav';
import {
  pullDeltasNow,
  resumeSyncOnLoad,
  setActiveProfile,
  setSyncConfig,
  signIn,
  signOut,
  signUp,
  useNuvioSyncState,
} from '../lib/nuvio-sync';

const CINEMETA_PRESET = 'https://v3-cinemeta.strem.io/manifest.json';

function maskUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}/•••/manifest.json`;
  } catch {
    return '•••/manifest.json';
  }
}

function resourceNames(manifest: { resources?: unknown }): string[] {
  if (!Array.isArray(manifest.resources)) return [];
  return manifest.resources.map((r) =>
    typeof r === 'string' ? r : ((r as { name?: string })?.name ?? 'resource'),
  );
}

export default function SettingsScreen() {
  const addons = useAddons();
  const [manifestInput, setManifestInput] = useState('');
  const [installBusy, setInstallBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [proxyInput, setProxyInput] = useState(() => getProxyTemplate());
  const [confirmClear, setConfirmClear] = useState(false);
  const importRef = useRef<HTMLInputElement | null>(null);
  const sync = useNuvioSyncState();
  const [syncEmail, setSyncEmail] = useState('');
  const [syncPassword, setSyncPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authMsg, setAuthMsg] = useState<string | null>(null);
  const [serverUrl, setServerUrl] = useState(sync.config.url);
  const [anonKeyInput, setAnonKeyInput] = useState(sync.config.anonKey);

  useEffect(() => {
    if (sync.session && sync.profiles.length === 0) resumeSyncOnLoad();
  }, [sync.session, sync.profiles.length]);

  const handleAuth = async (mode: 'in' | 'up') => {
    setAuthBusy(true);
    setAuthMsg(null);
    try {
      if (mode === 'in') await signIn(syncEmail, syncPassword);
      else await signUp(syncEmail, syncPassword);
      setSyncPassword('');
      setAuthMsg('Connected. Your addons and library are syncing with the official app.');
    } catch (err) {
      setAuthMsg(err instanceof Error ? err.message : 'Something went wrong. Try again.');
    } finally {
      setAuthBusy(false);
    }
  };

  const install = async (rawUrl: string) => {
    setError(null);
    setMessage(null);
    setInstallBusy(true);
    try {
      const manifestUrl = normalizeManifestUrl(rawUrl);
      if (addons.some((a) => a.manifestUrl === manifestUrl)) {
        throw new Error('That addon is already installed.');
      }
      const manifest = await fetchManifest(manifestUrl);
      addAddon({ manifestUrl, manifest, enabled: true, installedAt: Date.now() });
      setManifestInput('');
      setMessage(`Installed ${manifest.name}. Its catalogs now appear on Home and Discover.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Install failed. Check the URL and try again.');
    } finally {
      setInstallBusy(false);
    }
  };

  const onImportFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setMessage(null);
    try {
      const text = await file.text();
      if (!importJSON(text)) {
        setError('That file is not a valid Nuvio library backup.');
        return;
      }
      setMessage('Library imported.');
    } catch {
      setError('Could not read that file.');
    }
  };

  const onExport = () => {
    const blob = new Blob([exportJSON()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nuvio-library.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const standalone = isStandalone();
  const ios = isIOS();

  return (
    <main className="mx-auto w-full max-w-2xl px-4 pb-12 pt-4">
      <h1 className="text-2xl font-bold">Settings</h1>

      {/* Official Nuvio app connection */}
      <section className="mt-7" aria-labelledby="nuvio-account-heading">
        <h2 id="nuvio-account-heading" className="text-lg font-semibold">Official Nuvio app</h2>
        <p className="mt-1 text-sm leading-snug text-zinc-400">
          Sign in with the same Nuvio account you use in the official app
          (phone, TV, or desktop). Your addons, My List, watch progress, and
          history then sync both ways — start something on your TV, finish it
          here on your iPhone. Everything works locally without an account;
          the built-in demo catalog is never synced.
        </p>

        {!sync.session ? (
          <form
            className="mt-4 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void handleAuth('in');
            }}
          >
            <label className="block">
              <span className="mb-1 block text-sm text-zinc-300">Email</span>
              <input
                type="email"
                autoComplete="email"
                autoCapitalize="off"
                spellCheck={false}
                value={syncEmail}
                onChange={(e) => setSyncEmail(e.target.value)}
                required
                placeholder="you@example.com"
                className="min-h-[52px] w-full rounded-2xl bg-zinc-900 px-4 text-base text-white ring-1 ring-white/10 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-white"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm text-zinc-300">Password</span>
              <input
                type="password"
                autoComplete="current-password"
                value={syncPassword}
                onChange={(e) => setSyncPassword(e.target.value)}
                required
                placeholder="Your Nuvio account password"
                className="min-h-[52px] w-full rounded-2xl bg-zinc-900 px-4 text-base text-white ring-1 ring-white/10 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-white"
              />
            </label>
            <div className="flex flex-wrap gap-3">
              <button
                type="submit"
                disabled={authBusy || !syncEmail.trim() || !syncPassword}
                className="inline-flex min-h-[52px] items-center rounded-full bg-white px-6 text-sm font-semibold text-black disabled:opacity-40"
              >
                {authBusy ? 'Connecting…' : 'Sign in'}
              </button>
              <button
                type="button"
                disabled={authBusy || !syncEmail.trim() || !syncPassword}
                onClick={() => void handleAuth('up')}
                className="inline-flex min-h-[52px] items-center rounded-full bg-zinc-800 px-6 text-sm font-medium ring-1 ring-white/10 disabled:opacity-40"
              >
                Create account
              </button>
            </div>
          </form>
        ) : (
          <div className="mt-4 rounded-2xl bg-zinc-900 p-4 ring-1 ring-white/10">
            <p className="text-sm text-emerald-200">✓ Connected{sync.session.email ? ` as ${sync.session.email}` : ''}</p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <label className="text-sm text-zinc-300" htmlFor="sync-profile">
                Profile
              </label>
              <select
                id="sync-profile"
                value={sync.profileId}
                onChange={(e) => setActiveProfile(Number(e.target.value))}
                className="min-h-[48px] rounded-full bg-zinc-800 px-4 text-base text-white ring-1 ring-white/10"
              >
                {sync.profiles.length > 0 ? (
                  sync.profiles.map((p) => (
                    <option key={p.profile_index} value={p.profile_index}>
                      {p.name || `Profile ${p.profile_index}`}
                    </option>
                  ))
                ) : (
                  <option value={sync.profileId}>Profile {sync.profileId}</option>
                )}
              </select>
              <span className="text-xs text-zinc-500">
                {sync.lastSyncAt
                  ? `Last synced ${new Date(sync.lastSyncAt).toLocaleTimeString()}`
                  : 'Not synced yet'}
              </span>
            </div>
            <div className="mt-4 flex flex-wrap gap-3">
              <button
                type="button"
                disabled={sync.busy}
                onClick={() => void pullDeltasNow()}
                className="inline-flex min-h-[48px] items-center rounded-full bg-white px-5 text-sm font-semibold text-black disabled:opacity-40"
              >
                {sync.busy ? 'Syncing…' : 'Sync now'}
              </button>
              <button
                type="button"
                onClick={() => void signOut()}
                className="inline-flex min-h-[48px] items-center rounded-full bg-zinc-800 px-5 text-sm font-medium ring-1 ring-white/10"
              >
                Disconnect
              </button>
            </div>
            <p className="mt-3 text-xs leading-snug text-zinc-500">
              Changes sync automatically while you use the app. If both devices
              change the same item, the most recent one wins — same rule as the
              official apps.
            </p>
          </div>
        )}

        {authMsg && (
          <p role="status" className="mt-4 rounded-xl bg-zinc-800 px-4 py-3 text-sm leading-snug text-zinc-100 ring-1 ring-white/10">
            {authMsg}
          </p>
        )}
        {sync.error && (
          <p role="alert" className="mt-4 rounded-xl bg-red-500/15 px-4 py-3 text-sm leading-snug text-red-200 ring-1 ring-red-400/30">
            {sync.error}
          </p>
        )}

        <details className="mt-5">
          <summary className="inline-flex min-h-[44px] cursor-pointer items-center text-sm font-medium text-zinc-300">
            Custom sync server (advanced)
          </summary>
          <p className="mt-2 text-xs leading-snug text-zinc-500">
            Default: the official Nuvio server ({sync.config.url}). You can point
            this at a self-hosted Nuvio sync server instead — changing it signs
            you out.
          </p>
          <label className="mt-3 block">
            <span className="mb-1 block text-sm text-zinc-300">Server URL</span>
            <input
              type="url"
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              className="min-h-[52px] w-full rounded-2xl bg-zinc-900 px-4 text-base text-white ring-1 ring-white/10 focus:outline-none focus:ring-2 focus:ring-white"
            />
          </label>
          <label className="mt-3 block">
            <span className="mb-1 block text-sm text-zinc-300">Publishable (anon) key</span>
            <input
              type="password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              value={anonKeyInput}
              onChange={(e) => setAnonKeyInput(e.target.value)}
              className="min-h-[52px] w-full rounded-2xl bg-zinc-900 px-4 text-base text-white ring-1 ring-white/10 focus:outline-none focus:ring-2 focus:ring-white"
            />
          </label>
          <button
            type="button"
            onClick={() => {
              setSyncConfig(serverUrl, anonKeyInput);
              setServerUrl(serverUrl.trim().replace(/\/$/, ''));
              if (sync.session) void signOut();
              setAuthMsg('Server saved. Sign in to connect to it.');
            }}
            className="mt-3 inline-flex min-h-[48px] items-center rounded-full bg-zinc-800 px-5 text-sm font-medium ring-1 ring-white/10"
          >
            Save server
          </button>
        </details>
      </section>

      {/* Addons */}
      <section className="mt-7" aria-labelledby="addons-heading">
        <h2 id="addons-heading" className="text-lg font-semibold">Addons</h2>
        <p className="mt-1 text-sm leading-snug text-zinc-400">
          Paste an addon's install link (it ends with{' '}
          <code className="rounded bg-zinc-800 px-1">manifest.json</code>) — the same
          links you use in Stremio or the Nuvio apps.
        </p>

        <form
          className="mt-4"
          onSubmit={(e) => {
            e.preventDefault();
            void install(manifestInput);
          }}
        >
          <label className="block">
            <span className="sr-only">Addon manifest URL</span>
            <input
              value={manifestInput}
              onChange={(e) => setManifestInput(e.target.value)}
              type="url"
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="https://example.com/manifest.json"
              className="min-h-[52px] w-full rounded-2xl bg-zinc-900 px-4 text-base text-white ring-1 ring-white/10 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-white"
            />
          </label>
          <button
            type="submit"
            disabled={installBusy || !manifestInput.trim()}
            className="mt-3 inline-flex min-h-[52px] w-full items-center justify-center rounded-full bg-white px-6 text-base font-semibold text-black disabled:opacity-40 sm:w-auto"
          >
            {installBusy ? 'Installing…' : 'Install addon'}
          </button>
        </form>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-xs text-zinc-500">Try a public metadata addon:</span>
          <button
            type="button"
            disabled={installBusy}
            onClick={() => void install(CINEMETA_PRESET)}
            className="inline-flex min-h-[40px] items-center rounded-full bg-zinc-900 px-4 text-sm ring-1 ring-white/10 disabled:opacity-40"
          >
            Cinemeta (catalogs + details)
          </button>
        </div>
        <p className="mt-2 text-xs leading-snug text-zinc-500">
          Careful: some addon URLs contain your account keys. Treat them like
          passwords — anyone with the link can use your account. Nuvio Web masks
          these URLs here and never sends them anywhere except the addon itself.
        </p>

        {message && (
          <p role="status" className="mt-4 rounded-xl bg-emerald-500/15 px-4 py-3 text-sm text-emerald-200 ring-1 ring-emerald-400/30">
            {message}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-4 rounded-xl bg-red-500/15 px-4 py-3 text-sm leading-snug text-red-200 ring-1 ring-red-400/30">
            {error}
          </p>
        )}

        <ul className="mt-5 space-y-3">
          {addons.map((addon) => {
            const resources = resourceNames(addon.manifest);
            const removing = confirmRemove === addon.manifestUrl;
            return (
              <li key={addon.manifestUrl} className="rounded-2xl bg-zinc-900 p-4 ring-1 ring-white/10">
                <div className="flex items-start gap-3">
                  {addon.manifest.logo ? (
                    <img src={addon.manifest.logo} alt="" className="h-11 w-11 rounded-lg bg-black object-contain" />
                  ) : (
                    <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-zinc-800 font-bold" aria-hidden="true">
                      {addon.manifest.name.slice(0, 1)}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{addon.manifest.name}</p>
                    <p className="truncate text-xs text-zinc-500">{maskUrl(addon.manifestUrl)}</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {resources.map((r) => (
                        <span key={r} className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-zinc-200">
                          {r}
                        </span>
                      ))}
                      <span className="rounded-full bg-white/5 px-2 py-0.5 text-[11px] text-zinc-400">
                        {addon.manifest.catalogs?.length ?? 0} catalogs
                      </span>
                    </div>
                  </div>
                </div>
                <div className="mt-3 flex items-center gap-3">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={addon.enabled}
                    aria-label={`Enable ${addon.manifest.name}`}
                    onClick={() => setAddonEnabled(addon.manifestUrl, !addon.enabled)}
                    className={`relative h-[32px] w-[52px] shrink-0 rounded-full transition-colors ${addon.enabled ? 'bg-white' : 'bg-zinc-700'}`}
                  >
                    <span
                      className={`absolute top-1 h-[24px] w-[24px] rounded-full bg-black transition-all ${addon.enabled ? 'left-[24px]' : 'left-1 bg-white'}`}
                    />
                  </button>
                  <span className="text-sm text-zinc-300">{addon.enabled ? 'Enabled' : 'Disabled'}</span>
                  <span className="flex-1" />
                  <button
                    type="button"
                    onClick={() => {
                      if (removing) {
                        removeAddon(addon.manifestUrl);
                        setConfirmRemove(null);
                      } else {
                        setConfirmRemove(addon.manifestUrl);
                      }
                    }}
                    className={`inline-flex min-h-[44px] items-center rounded-full px-4 text-sm font-medium ring-1 ${
                      removing ? 'bg-red-500 text-white ring-red-400' : 'bg-zinc-800 text-zinc-200 ring-white/10'
                    }`}
                  >
                    {removing ? 'Tap again to remove' : 'Remove'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
        {addons.length === 0 && (
          <p className="mt-4 text-sm text-zinc-400">
            No addons yet — you'll see the demo catalog on Home meanwhile.
          </p>
        )}
      </section>

      {/* Install on iPhone */}
      <section className="mt-10" aria-labelledby="install-heading">
        <h2 id="install-heading" className="text-lg font-semibold">Install on iPhone — no App Store</h2>
        {standalone ? (
          <p className="mt-2 rounded-xl bg-emerald-500/15 px-4 py-3 text-sm text-emerald-200 ring-1 ring-emerald-400/30">
            ✓ Nuvio is installed on your Home Screen. It launches full-screen like an app.
          </p>
        ) : (
          <ol className="mt-3 space-y-2 text-sm leading-snug text-zinc-300">
            <li className="rounded-xl bg-zinc-900 px-4 py-3 ring-1 ring-white/10">
              1. Open this page in <strong>Safari</strong>{ios ? '' : ' (on iPhone)'} and tap the <strong>Share</strong> button.
            </li>
            <li className="rounded-xl bg-zinc-900 px-4 py-3 ring-1 ring-white/10">
              2. Scroll and tap <strong>Add to Home Screen</strong>.
            </li>
            <li className="rounded-xl bg-zinc-900 px-4 py-3 ring-1 ring-white/10">
              3. Tap <strong>Add</strong> — Nuvio now opens full-screen from your Home Screen, and your library is protected from Safari clearing site data.
            </li>
          </ol>
        )}
      </section>

      {/* Advanced: CORS proxy */}
      <section className="mt-10" aria-labelledby="proxy-heading">
        <h2 id="proxy-heading" className="text-lg font-semibold">Advanced: CORS proxy</h2>
        <p className="mt-1 text-sm leading-snug text-zinc-400">
          Some addons block browser requests (CORS). If an install fails with a
          reachability error, you can route addon requests through a proxy you
          trust. Leave empty to connect directly. Use{' '}
          <code className="rounded bg-zinc-800 px-1">{'{url}'}</code> as the placeholder,
          e.g. <code className="rounded bg-zinc-800 px-1">https://your-proxy.example/?url={'{url}'}</code>
        </p>
        <label className="mt-3 block">
          <span className="sr-only">CORS proxy template</span>
          <input
            value={proxyInput}
            onChange={(e) => setProxyInput(e.target.value)}
            type="text"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Leave empty for direct connections"
            className="min-h-[52px] w-full rounded-2xl bg-zinc-900 px-4 text-base text-white ring-1 ring-white/10 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-white"
          />
        </label>
        <button
          type="button"
          onClick={() => {
            setProxyTemplate(proxyInput.trim());
            setMessage('Proxy setting saved. Reload Home to retry your addons.');
          }}
          className="mt-3 inline-flex min-h-[48px] items-center rounded-full bg-white px-6 text-sm font-semibold text-black"
        >
          Save proxy setting
        </button>
        <p className="mt-2 text-xs leading-snug text-zinc-500">
          A proxy can see the URLs it forwards, including addon URLs with keys.
          Only use one you trust.
        </p>
      </section>

      {/* Library data */}
      <section className="mt-10" aria-labelledby="library-heading">
        <h2 id="library-heading" className="text-lg font-semibold">Your library on this device</h2>
        <p className="mt-1 text-sm leading-snug text-zinc-400">
          My List, history, and watch progress live in this browser. Installing
          to your Home Screen protects them from Safari's automatic cleanup.
          Export a backup before switching devices.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={onExport}
            className="inline-flex min-h-[48px] items-center rounded-full bg-zinc-800 px-5 text-sm font-medium ring-1 ring-white/10"
          >
            Export backup
          </button>
          <button
            type="button"
            onClick={() => importRef.current?.click()}
            className="inline-flex min-h-[48px] items-center rounded-full bg-zinc-800 px-5 text-sm font-medium ring-1 ring-white/10"
          >
            Import backup
          </button>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            aria-label="Import library backup file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              void onImportFile(file);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => {
              if (confirmClear) {
                clearAll();
                setConfirmClear(false);
                setMessage('Library erased from this device.');
              } else {
                setConfirmClear(true);
              }
            }}
            className={`inline-flex min-h-[48px] items-center rounded-full px-5 text-sm font-medium ring-1 ${
              confirmClear ? 'bg-red-500 text-white ring-red-400' : 'bg-zinc-900 text-zinc-200 ring-white/10'
            }`}
          >
            {confirmClear ? 'Tap again to erase' : 'Erase library'}
          </button>
        </div>
      </section>

      {/* About */}
      <section className="mt-10 border-t border-white/10 pt-6" aria-labelledby="about-heading">
        <h2 id="about-heading" className="text-lg font-semibold">About Nuvio Web</h2>
        <p className="mt-2 text-sm leading-snug text-zinc-400">
          Nuvio Web is an open-source media client. It hosts no content: your
          addons provide catalogs, details, streams, and subtitles — the same
          model as the Nuvio and Stremio apps. Streams that come back as direct
          links (including debrid-backed ones) play right here; raw torrent
          streams can't run in a browser and will say so.
        </p>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="mt-4 inline-flex min-h-[44px] items-center text-sm font-medium text-white"
        >
          ← Back to Home
        </button>
      </section>
    </main>
  );
}
