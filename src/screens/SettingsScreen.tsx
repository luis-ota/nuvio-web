import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronLeft,
  Cpu,
  Database,
  Download,
  Globe,
  Info,
  LogOut,
  Palette,
  Play,
  Plus,
  Puzzle,
  RefreshCw,
  Server,
  Smartphone,
  Square,
  Terminal,
  Trash2,
  Upload,
  User,
} from 'lucide-react';
import {
  fetchManifest,
  getProxyTemplate,
  getStreamingServerFallbacks,
  getStreamingServerUrl,
  normalizeManifestUrl,
  probeStreamingServer,
  setProxyTemplate,
  setStreamingServerFallbacks,
  setStreamingServerUrl,
} from '../lib/addon-client';
import {
  addAddon,
  removeAddon,
  setAddonEnabled,
  updateAddonManifest,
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
import {
  ACCENT_THEMES,
  setAccentTheme,
  setAmoledMode,
  useThemeSettings,
} from '../lib/theme-store';
import type { InstalledAddon } from '../lib/types';
import {
  getWispUrl,
  isUnkernelSupported,
  setWispUrl,
  startUnkernelServer,
  stopUnkernelServer,
  useUnkernelState,
  type UnkernelStatus,
} from '../lib/unkernel-server';

const ADDON_PRESETS = [
  { label: 'Cinemeta (catalogs)', url: 'https://v3-cinemeta.strem.io/manifest.json' },
  { label: 'MediaFusion (ElfHosted)', url: 'https://mediafusion.elfhosted.com/manifest.json' },
  { label: 'Comet (ElfHosted)', url: 'https://comet.elfhosted.com/manifest.json' },
  { label: 'Jackettio (ElfHosted)', url: 'https://jackettio.elfhosted.com/manifest.json' },
] as const;
const LOCAL_STREMIO_HTTPS_URL = 'https://local.strem.io:12470';
const LOCAL_STREMIO_HTTP_URL = 'http://127.0.0.1:11470';
const CARD_CLASS =
  'rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-4 sm:p-5';
const INPUT_CLASS =
  'min-h-[48px] w-full rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-4 text-sm text-[var(--color-text)] placeholder:text-[var(--color-dim)] focus:border-[var(--color-accent)] focus:outline-none';
const MAX_VISIBLE_LOG_LINES = 100;
const LOG_FLUSH_MS = 250;

function maskUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}/.../manifest.json`;
  } catch {
    return '.../manifest.json';
  }
}

function resourceNames(manifest: { resources?: unknown }): string[] {
  if (!Array.isArray(manifest.resources)) return [];
  return manifest.resources.map((r) =>
    typeof r === 'string' ? r : ((r as { name?: string })?.name ?? 'resource'),
  );
}

const VmStageText = memo(function VmStageText({ stage }: { stage: string }) {
  if (!stage) return null;
  return <p className="text-xs font-medium text-[var(--color-text)]">{stage}</p>;
});

const VmControls = memo(function VmControls({
  status,
  serverUrl,
  onMessage,
}: {
  status: UnkernelStatus;
  serverUrl: string | null;
  onMessage: (msg: string) => void;
}) {
  const [wispInput, setWispInput] = useState(() => getWispUrl());
  const [vmProbe, setVmProbe] = useState<{ ok: boolean; latencyMs: number } | null>(null);
  const [vmProbing, setVmProbing] = useState(false);

  return (
    <>
    <div className="flex flex-wrap items-center gap-2">
      {status === 'running' ||
      status === 'booting' ||
      status === 'installing' ? (
        <button
          type="button"
          onClick={() => {
            setVmProbe(null);
            void stopUnkernelServer();
          }}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-4 text-xs font-semibold text-[var(--color-text)]"
        >
          {status === 'booting' || status === 'installing' ? (
            <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
          )}
          Stop VM
        </button>
      ) : (
        <button
          type="button"
          onClick={() => {
            setVmProbe(null);
            void startUnkernelServer().catch(() => undefined);
          }}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-2xl bg-[var(--color-accent)] px-5 text-xs font-semibold text-[var(--color-accent-ink)]"
        >
          <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
          Start VM
        </button>
      )}

      {serverUrl && (
        <button
          type="button"
          disabled={vmProbing}
          onClick={() => {
            const target = serverUrl;
            if (!target) return;
            setVmProbing(true);
            void probeStreamingServer(target)
              .then((res) => setVmProbe(res))
              .finally(() => setVmProbing(false));
          }}
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-4 text-xs font-medium text-[var(--color-text)] disabled:opacity-40"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${vmProbing ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          Test VM endpoint
        </button>
      )}

      {vmProbe && (
        <span className="inline-flex items-center gap-1.5 text-xs text-[var(--color-dim)]">
          <span
            className={`h-2 w-2 rounded-full ${
              vmProbe.ok ? 'bg-emerald-400' : 'bg-red-400'
            }`}
            aria-hidden="true"
          />
          {vmProbe.ok ? `200 OK (${vmProbe.latencyMs} ms)` : 'Offline'}
        </span>
      )}
    </div>

    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
      <label className="min-w-0 flex-1">
        <span className="mb-1 block text-xs text-[var(--color-dim)]">
          Wisp Proxy URL (wss://)
        </span>
        <input
          value={wispInput}
          onChange={(e) => setWispInput(e.target.value)}
          type="url"
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="wss://anura.pro/"
          className={INPUT_CLASS}
        />
      </label>
      <button
        type="button"
        onClick={() => {
          setWispUrl(wispInput);
          setWispInput(getWispUrl());
          onMessage('Wisp proxy URL saved.');
        }}
        className="inline-flex min-h-[48px] shrink-0 items-center justify-center rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-4 text-xs font-semibold text-[var(--color-text)]"
      >
        Save Wisp
      </button>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-[var(--color-dim)]">Presets:</span>
      {(
        [
          ['Anura', 'wss://anura.pro/'],
          ['Mercury', 'wss://wisp.mercurywork.shop/'],
          ['Unkernel (localhost)', 'wss://wisp.unkernel.dev:6680/'],
        ] as const
      ).map(([label, url]) => (
        <button
          key={url}
          type="button"
          onClick={() => {
            setWispUrl(url);
            setWispInput(url);
            onMessage(`Wisp preset selected: ${label}`);
          }}
          className="inline-flex min-h-[34px] items-center rounded-full border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3 text-xs font-medium text-[var(--color-text)]"
        >
          {label}
        </button>
      ))}
    </div>
    </>
  );
});

const LogPre = memo(function LogPre({ lines }: { lines: string[] }) {
  const text = useMemo(() => lines.join('\n'), [lines]);
  const preRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    const el = preRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [text]);

  return (
    <pre
      ref={preRef}
      className="mt-2 max-h-48 max-w-full overflow-x-auto overflow-y-auto rounded-2xl border border-[var(--color-line)] bg-black/60 p-3 font-mono text-[11px] leading-relaxed text-zinc-300"
    >
      {text}
    </pre>
  );
});

function VmLogViewer({ logs, status }: { logs: string[]; status: UnkernelStatus }) {
  const [isOpen, setIsOpen] = useState(false);
  const [visibleLogs, setVisibleLogs] = useState<string[]>([]);
  const pendingLogsRef = useRef(logs);
  const flushedLogsRef = useRef<string[] | null>(null);
  const flushTimerRef = useRef<number | null>(null);

  const flushLogs = useCallback(() => {
    flushTimerRef.current = null;
    const latest = pendingLogsRef.current;
    if (flushedLogsRef.current === latest) return;
    flushedLogsRef.current = latest;
    setVisibleLogs(latest.slice(-MAX_VISIBLE_LOG_LINES));
  }, []);

  useEffect(() => {
    if (status === 'error') {
      setIsOpen(true);
    }
  }, [status]);

  useEffect(() => {
    if (!isOpen) return;
    pendingLogsRef.current = logs;
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    flushLogs();
    // logs intentionally omitted: opening flushes the latest render's logs.
  }, [isOpen, flushLogs]);

  useEffect(() => {
    pendingLogsRef.current = logs;
    if (!isOpen) return;
    if (flushedLogsRef.current === logs) return;
    if (flushTimerRef.current !== null) return;
    flushTimerRef.current = window.setTimeout(flushLogs, LOG_FLUSH_MS);
  }, [logs, isOpen, flushLogs]);

  useEffect(() => {
    return () => {
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
      }
    };
  }, []);

  if (logs.length === 0) return null;

  return (
    <details
      className="mt-3"
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
    >
      <summary className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 text-xs font-medium text-[var(--color-dim)] hover:text-[var(--color-text)]">
        <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
        Live boot logs ({logs.length} lines)
      </summary>
      {isOpen && <LogPre lines={visibleLogs} />}
    </details>
  );
}

const UnkernelSection = memo(function UnkernelSection({
  onMessage,
}: {
  onMessage: (msg: string) => void;
}) {
  const unkernel = useUnkernelState();
  const [unkernelSupported] = useState(isUnkernelSupported);

  return (
    <section className={CARD_CLASS} aria-labelledby="unkernel-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <Cpu className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
          <h2 id="unkernel-heading" className="text-base font-semibold">
            In-Browser Streaming Server (Unkernel · Chrome)
          </h2>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
            unkernel.status === 'running'
              ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-400/30'
              : unkernel.status === 'error'
                ? 'bg-red-500/15 text-red-200 ring-1 ring-red-400/30'
                : unkernel.status === 'booting' || unkernel.status === 'installing'
                  ? 'bg-amber-400/15 text-amber-200 ring-1 ring-amber-400/30'
                  : 'bg-white/10 text-[var(--color-dim)]'
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              unkernel.status === 'running'
                ? 'bg-emerald-400'
                : unkernel.status === 'error'
                  ? 'bg-red-400'
                  : unkernel.status === 'booting' || unkernel.status === 'installing'
                    ? 'animate-pulse bg-amber-300'
                    : 'bg-[var(--color-dim)]'
            }`}
            aria-hidden="true"
          />
          {unkernel.status === 'running'
            ? 'Running'
            : unkernel.status === 'booting'
              ? 'Booting'
              : unkernel.status === 'installing'
                ? 'Installing'
                : unkernel.status === 'error'
                  ? 'Error'
                  : 'Idle'}
        </span>
      </div>

    <p className="mt-1.5 text-xs leading-relaxed text-[var(--color-dim)]">
      Boot an Alpine Linux WebAssembly VM directly in Chrome to run a local torrent
      streaming server on{' '}
      <code className="rounded bg-[var(--color-surface-2)] px-1.5 py-0.5 text-[var(--color-text)]">
        127.0.0.1:11470
      </code>
      . Requires a Wisp WebSocket proxy for P2P TCP/UDP.
    </p>

    {!unkernelSupported ? (
      <div className="mt-3 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3.5 py-2.5 text-xs text-[var(--color-dim)]">
        Requires Chrome / Edge 137+ (WebAssembly JSPI)
      </div>
    ) : (
      <div className="mt-3.5 space-y-3">
        <VmStageText stage={unkernel.stage} />
        <VmControls
          status={unkernel.status}
          serverUrl={unkernel.serverUrl}
          onMessage={onMessage}
        />
      </div>
    )}

    {unkernel.error && (
      <p
        role="alert"
        className="mt-3 flex items-start gap-2 rounded-2xl border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-3.5 py-2.5 text-xs text-red-200"
      >
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">{unkernel.error}</span>
      </p>
    )}

    <VmLogViewer logs={unkernel.logs} status={unkernel.status} />
    </section>
  );
});

const AddonRow = memo(function AddonRow({
  addon,
  removing,
  refreshing,
  onRefresh,
  onRemoveToggle,
}: {
  addon: InstalledAddon;
  removing: boolean;
  refreshing: boolean;
  onRefresh: (manifestUrl: string, name: string) => void;
  onRemoveToggle: (manifestUrl: string, removing: boolean) => void;
}) {
  const resources = useMemo(() => resourceNames(addon.manifest), [addon.manifest]);
  const maskedUrl = useMemo(() => maskUrl(addon.manifestUrl), [addon.manifestUrl]);

  return (
    <li className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-2)] p-3.5">
      <div className="flex items-start gap-3">
        {addon.manifest.logo ? (
          <img
            src={addon.manifest.logo}
            alt=""
            className="h-10 w-10 shrink-0 rounded-xl bg-black/50 object-contain"
          />
        ) : (
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/10 text-sm font-bold"
            aria-hidden="true"
          >
            {addon.manifest.name.slice(0, 1)}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{addon.manifest.name}</p>
          <p className="truncate text-xs text-[var(--color-dim)]">
            {maskedUrl}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {resources.map((r) => (
              <span
                key={r}
                className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-[var(--color-text)]"
              >
                {r}
              </span>
            ))}
            <span className="rounded-full bg-white/5 px-2 py-0.5 text-[11px] text-[var(--color-dim)]">
              {addon.manifest.catalogs?.length ?? 0} catalogs
            </span>
          </div>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-2.5 border-t border-[var(--color-line)] pt-3">
        <button
          type="button"
          role="switch"
          aria-checked={addon.enabled}
          aria-label={`Enable ${addon.manifest.name}`}
          onClick={() => setAddonEnabled(addon.manifestUrl, !addon.enabled)}
          className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
            addon.enabled ? 'bg-[var(--color-accent)]' : 'bg-white/15'
          }`}
        >
          <span
            className={`absolute top-1 h-5 w-5 rounded-full transition-all ${
              addon.enabled
                ? 'left-6 bg-[var(--color-accent-ink)]'
                : 'left-1 bg-white'
            }`}
          />
        </button>
        <span className="text-xs text-[var(--color-dim)]">
          {addon.enabled ? 'Enabled' : 'Disabled'}
        </span>
        <span className="flex-1" />
        <button
          type="button"
          aria-label={`Refresh ${addon.manifest.name}`}
          disabled={refreshing}
          onClick={() => onRefresh(addon.manifestUrl, addon.manifest.name)}
          className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-text)] disabled:opacity-40"
        >
          <RefreshCw
            className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
        </button>
        <button
          type="button"
          onClick={() => onRemoveToggle(addon.manifestUrl, removing)}
          className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3 text-xs font-medium transition ${
            removing
              ? 'bg-red-500 text-white'
              : 'border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-dim)] hover:text-[var(--color-text)]'
          }`}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          {removing ? 'Confirm' : 'Remove'}
        </button>
      </div>
    </li>
  );
});

const StreamingServerSection = memo(function StreamingServerSection() {
  const [streamingServerInput, setStreamingServerInput] = useState(() => getStreamingServerUrl());
  const [fallbackInputs, setFallbackInputs] = useState<[string, string, string]>(() => {
    const saved = getStreamingServerFallbacks();
    return [saved[0] ?? '', saved[1] ?? '', saved[2] ?? ''];
  });
  const [serverProbes, setServerProbes] = useState<
    Record<string, { ok: boolean; latencyMs: number }>
  >({});
  const [probingServers, setProbingServers] = useState(false);
  const [streamingMsg, setStreamingMsg] = useState<string | null>(null);
  const [streamingErr, setStreamingErr] = useState<string | null>(null);

  return (
    <section className={CARD_CLASS} aria-labelledby="streaming-server-heading">
      <div className="flex items-center gap-2.5">
        <Server className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
        <h2 id="streaming-server-heading" className="text-base font-semibold">
          Streaming Server (Torrent Playback)
        </h2>
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-[var(--color-dim)]">
        Browsers cannot stream raw BitTorrent P2P directly. Configure your primary Stremio
        Service or self-hosted server plus up to 3 automatic fallback servers.
      </p>

      <div className="mt-3.5 space-y-2.5">
        <label className="block">
          <span className="mb-1 block text-xs text-[var(--color-dim)]">
            Primary Server URL
          </span>
          <input
            value={streamingServerInput}
            onChange={(e) => setStreamingServerInput(e.target.value)}
            type="url"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder={LOCAL_STREMIO_HTTP_URL}
            className={INPUT_CLASS}
          />
        </label>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {([0, 1, 2] as const).map((idx) => (
            <label key={idx} className="block">
              <span className="mb-1 block text-[11px] text-[var(--color-dim)]">
                Fallback {idx + 1}
              </span>
              <input
                value={fallbackInputs[idx]}
                onChange={(e) => {
                  const next: [string, string, string] = [...fallbackInputs];
                  next[idx] = e.target.value;
                  setFallbackInputs(next);
                }}
                type="url"
                inputMode="url"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder="https://..."
                className={INPUT_CLASS}
              />
            </label>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              setStreamingErr(null);
              setStreamingMsg(null);
              const allRaw = [streamingServerInput, ...fallbackInputs];
              for (const raw of allRaw) {
                const trimmed = raw.trim().replace(/\/+$/, '');
                if (!trimmed) continue;
                try {
                  const parsed = new URL(trimmed);
                  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                    setStreamingErr('All server URLs must start with http:// or https://.');
                    return;
                  }
                } catch {
                  setStreamingErr(
                    'Enter valid server URLs (for example http://127.0.0.1:11470).',
                  );
                  return;
                }
              }
              setStreamingServerUrl(streamingServerInput);
              setStreamingServerFallbacks(fallbackInputs);
              const savedPrimary = getStreamingServerUrl();
              const savedFallbacks = getStreamingServerFallbacks();
              setStreamingServerInput(savedPrimary);
              setFallbackInputs([
                savedFallbacks[0] ?? '',
                savedFallbacks[1] ?? '',
                savedFallbacks[2] ?? '',
              ]);
              setStreamingMsg(
                savedPrimary || savedFallbacks.length > 0
                  ? 'Streaming server pool saved. Player will fail over automatically.'
                  : 'Streaming servers cleared.',
              );
            }}
            className="inline-flex min-h-[42px] items-center justify-center rounded-2xl bg-[var(--color-accent)] px-5 text-xs font-semibold text-[var(--color-accent-ink)]"
          >
            Save servers
          </button>

          <button
            type="button"
            disabled={probingServers}
            onClick={() => {
              setStreamingErr(null);
              setStreamingMsg(null);
              const targets = [streamingServerInput, ...fallbackInputs]
                .map((u) => u.trim().replace(/\/+$/, ''))
                .filter(Boolean);
              if (targets.length === 0) {
                setStreamingErr('Enter at least one server URL to test.');
                return;
              }
              setProbingServers(true);
              void Promise.all(
                targets.map(async (target) => {
                  const res = await probeStreamingServer(target);
                  return [target, res] as const;
                }),
              )
                .then((entries) => {
                  const next: Record<string, { ok: boolean; latencyMs: number }> = {};
                  for (const [k, v] of entries) next[k] = v;
                  setServerProbes(next);
                })
                .finally(() => setProbingServers(false));
            }}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-4 text-xs font-medium text-[var(--color-text)] disabled:opacity-40"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${probingServers ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            {probingServers ? 'Testing...' : 'Test servers'}
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="text-xs text-[var(--color-dim)]">Quick fill:</span>
        <button
          type="button"
          onClick={() => {
            setStreamingErr(null);
            setStreamingServerInput(LOCAL_STREMIO_HTTPS_URL);
            setStreamingServerUrl(LOCAL_STREMIO_HTTPS_URL);
            setStreamingMsg('Local Stremio HTTPS saved (local.strem.io:12470).');
          }}
          className="inline-flex min-h-[36px] items-center rounded-full border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3.5 text-xs font-medium text-[var(--color-text)]"
        >
          Local Stremio HTTPS (12470)
        </button>
        <button
          type="button"
          onClick={() => {
            setStreamingErr(null);
            setStreamingServerInput(LOCAL_STREMIO_HTTP_URL);
            setStreamingServerUrl(LOCAL_STREMIO_HTTP_URL);
            setStreamingMsg('Local Stremio HTTP saved (127.0.0.1:11470).');
          }}
          className="inline-flex min-h-[36px] items-center rounded-full border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3.5 text-xs font-medium text-[var(--color-text)]"
        >
          Local Stremio HTTP (11470)
        </button>
      </div>

      {Object.keys(serverProbes).length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {Object.entries(serverProbes).map(([url, result]) => (
            <li
              key={url}
              className="flex items-center justify-between gap-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3 py-2 text-xs"
            >
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    result.ok ? 'bg-emerald-400' : 'bg-red-400'
                  }`}
                  aria-hidden="true"
                />
                <span className="truncate text-[var(--color-text)]">{url}</span>
              </span>
              <span className="shrink-0 text-[11px] font-medium text-[var(--color-dim)]">
                {result.ok ? `${result.latencyMs} ms` : 'Offline'}
              </span>
            </li>
          ))}
        </ul>
      )}

      {streamingMsg && (
        <p
          role="status"
          className="mt-3 flex items-center gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200"
        >
          <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{streamingMsg}</span>
        </p>
      )}
      {streamingErr && (
        <p
          role="alert"
          className="mt-3 flex items-center gap-2 rounded-2xl border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-3.5 py-2.5 text-xs text-red-200"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{streamingErr}</span>
        </p>
      )}
    </section>
  );
});

const ProxySection = memo(function ProxySection({
  onMessage,
}: {
  onMessage: (msg: string) => void;
}) {
  const [proxyInput, setProxyInput] = useState(() => getProxyTemplate());

  return (
    <section className={CARD_CLASS} aria-labelledby="proxy-heading">
      <div className="flex items-center gap-2.5">
        <Globe className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
        <h2 id="proxy-heading" className="text-base font-semibold">
          CORS / DNS Proxy
        </h2>
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-[var(--color-dim)]">
        Optional proxy templates (up to 3, one per line) for addons blocked by CORS or ISP
        DNS (such as Torrentio in Brazil). Use{' '}
        <code className="rounded bg-[var(--color-surface-2)] px-1.5 py-0.5 text-[var(--color-text)]">
          {'{url}'}
        </code>{' '}
        as placeholder. Direct requests run first, then fall back through each proxy. You can
        also enable 1.1.1.1 / Cloudflare DNS on your device.
      </p>
      <div className="mt-3 space-y-2.5">
        <label className="block">
          <span className="sr-only">CORS and DNS proxy templates</span>
          <textarea
            rows={3}
            value={proxyInput}
            onChange={(e) => setProxyInput(e.target.value)}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder={'https://your-worker.workers.dev/?url={url}\n(Leave empty for direct connections)'}
            className="w-full rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-4 py-3 text-xs text-[var(--color-text)] placeholder:text-[var(--color-dim)] focus:border-[var(--color-accent)] focus:outline-none"
          />
        </label>
        <button
          type="button"
          onClick={() => {
            setProxyTemplate(proxyInput.trim());
            onMessage('Proxy setting saved. Reload Home to retry your addons.');
          }}
          className="inline-flex min-h-[44px] items-center justify-center rounded-2xl bg-[var(--color-accent)] px-5 text-xs font-semibold text-[var(--color-accent-ink)]"
        >
          Save proxies
        </button>
      </div>
    </section>
  );
});

const CustomSyncServer = memo(function CustomSyncServer({
  configUrl,
  initialUrl,
  initialAnonKey,
  hasSession,
  onSaved,
}: {
  configUrl: string;
  initialUrl: string;
  initialAnonKey: string;
  hasSession: boolean;
  onSaved: (msg: string) => void;
}) {
  const [serverUrl, setServerUrl] = useState(initialUrl);
  const [anonKeyInput, setAnonKeyInput] = useState(initialAnonKey);

  return (
    <div className="mt-2.5 space-y-2.5 border-t border-[var(--color-line)] pt-3">
      <p className="break-all text-xs text-[var(--color-dim)]">
        Default: {configUrl}. Changing this signs you out.
      </p>
      <label className="block">
        <span className="mb-1 block text-xs text-[var(--color-dim)]">Server URL</span>
        <input
          type="url"
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={serverUrl}
          onChange={(e) => setServerUrl(e.target.value)}
          className={INPUT_CLASS}
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-xs text-[var(--color-dim)]">
          Publishable (anon) key
        </span>
        <input
          type="password"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={anonKeyInput}
          onChange={(e) => setAnonKeyInput(e.target.value)}
          className={INPUT_CLASS}
        />
      </label>
      <button
        type="button"
        onClick={() => {
          setSyncConfig(serverUrl, anonKeyInput);
          setServerUrl(serverUrl.trim().replace(/\/$/, ''));
          if (hasSession) void signOut();
          onSaved('Server saved. Sign in to connect to it.');
        }}
        className="inline-flex min-h-[40px] items-center rounded-full border border-[var(--color-line)] bg-[var(--color-surface-2)] px-4 text-xs font-medium text-[var(--color-text)]"
      >
        Save server
      </button>
    </div>
  );
});

export default function SettingsScreen() {
  const addons = useAddons();
  const theme = useThemeSettings();
  const sync = useNuvioSyncState();

  const [manifestInput, setManifestInput] = useState('');
  const [installBusy, setInstallBusy] = useState(false);
  const [refreshingUrl, setRefreshingUrl] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const importRef = useRef<HTMLInputElement | null>(null);

  const [syncOpen, setSyncOpen] = useState(false);
  const [syncEmail, setSyncEmail] = useState('');
  const [syncPassword, setSyncPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authMsg, setAuthMsg] = useState<string | null>(null);
  const [customSyncOpen, setCustomSyncOpen] = useState(false);
  const [customSyncMounted, setCustomSyncMounted] = useState(false);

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

  const refreshAddon = useCallback(async (manifestUrl: string, name: string) => {
    setError(null);
    setMessage(null);
    setRefreshingUrl(manifestUrl);
    try {
      const manifest = await fetchManifest(manifestUrl);
      updateAddonManifest(manifestUrl, manifest);
      setMessage(`Refreshed ${manifest.name || name}.`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : `Could not refresh ${name}. Check your connection.`,
      );
    } finally {
      setRefreshingUrl(null);
    }
  }, []);

  const handleMessage = useCallback((msg: string) => setMessage(msg), []);
  const handleAuthMsg = useCallback((msg: string) => setAuthMsg(msg), []);
  const handleRemoveToggle = useCallback((manifestUrl: string, removing: boolean) => {
    if (removing) {
      removeAddon(manifestUrl);
      setConfirmRemove(null);
    } else {
      setConfirmRemove(manifestUrl);
    }
  }, []);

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
    <main className="pt-safe pb-nav-safe mx-auto w-full max-w-2xl px-4 md:pb-12">
      <header className="pb-2 pt-4">
        <h1 className="text-2xl font-bold tracking-tight">Settings</h1>
        <p className="mt-0.5 text-sm text-[var(--color-dim)]">
          Appearance, addons, account sync, and local data
        </p>
      </header>

      <div className="mt-5 space-y-5">
        {/* Appearance */}
        <section className={CARD_CLASS} aria-labelledby="appearance-heading">
          <div className="flex items-center gap-2.5">
            <Palette className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2 id="appearance-heading" className="text-base font-semibold">
              Appearance
            </h2>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--color-dim)]">
            Customize your Nuvio accent color and OLED black surface mode.
          </p>

          <div className="mt-4">
            <p className="text-xs font-medium text-[var(--color-dim)]">Accent color</p>
            <div className="mt-2.5 grid grid-cols-3 gap-2 sm:grid-cols-6">
              {ACCENT_THEMES.map((item) => {
                const active = theme.accent === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setAccentTheme(item.id)}
                    className={`flex flex-col items-center gap-1.5 rounded-2xl border px-2 py-2.5 text-xs font-medium transition ${
                      active
                        ? 'border-[var(--color-accent)] bg-[var(--color-surface-2)] text-[var(--color-text)]'
                        : 'border-[var(--color-line)] bg-transparent text-[var(--color-dim)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    <span
                      className="flex h-7 w-7 items-center justify-center rounded-full ring-1 ring-white/20"
                      style={{ backgroundColor: item.accent, color: item.ink }}
                    >
                      {active && <Check className="h-4 w-4" aria-hidden="true" />}
                    </span>
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mt-4 flex items-center justify-between gap-4 border-t border-[var(--color-line)] pt-4">
            <div>
              <p className="text-sm font-medium">AMOLED pure black</p>
              <p className="text-xs text-[var(--color-dim)]">
                Use true #000000 background for OLED displays
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={theme.amoled}
              aria-label="AMOLED pure black"
              onClick={() => setAmoledMode(!theme.amoled)}
              className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${
                theme.amoled ? 'bg-[var(--color-accent)]' : 'bg-[var(--color-surface-2)]'
              }`}
            >
              <span
                className={`absolute top-1 h-6 w-6 rounded-full transition-all ${
                  theme.amoled
                    ? 'left-7 bg-[var(--color-accent-ink)]'
                    : 'left-1 bg-[var(--color-dim)]'
                }`}
              />
            </button>
          </div>
        </section>

        {/* Addons */}
        <section className={CARD_CLASS} aria-labelledby="addons-heading">
          <div className="flex items-center gap-2.5">
            <Puzzle className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2 id="addons-heading" className="text-base font-semibold">
              Addons
            </h2>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--color-dim)]">
            Paste a Stremio/Nuvio addon link ending with{' '}
            <code className="rounded bg-[var(--color-surface-2)] px-1.5 py-0.5 text-[var(--color-text)]">
              manifest.json
            </code>
            .
          </p>

          <form
            className="mt-3.5 flex flex-col gap-2.5 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault();
              void install(manifestInput);
            }}
          >
            <label className="min-w-0 flex-1">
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
                className={INPUT_CLASS}
              />
            </label>
            <button
              type="submit"
              disabled={installBusy || !manifestInput.trim()}
              className="inline-flex min-h-[48px] shrink-0 items-center justify-center gap-2 rounded-2xl bg-[var(--color-accent)] px-5 text-sm font-semibold text-[var(--color-accent-ink)] disabled:opacity-40"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {installBusy ? 'Installing...' : 'Install'}
            </button>
          </form>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-xs text-[var(--color-dim)]">Quick presets:</span>
            {ADDON_PRESETS.map((preset) => (
              <button
                key={preset.url}
                type="button"
                disabled={installBusy}
                onClick={() => void install(preset.url)}
                className="inline-flex min-h-[36px] items-center rounded-full border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3.5 text-xs font-medium text-[var(--color-text)] disabled:opacity-40"
              >
                {preset.label}
              </button>
            ))}
          </div>

          {message && (
            <p
              role="status"
              className="mt-3.5 flex items-center gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200"
            >
              <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{message}</span>
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="mt-3.5 flex items-center gap-2 rounded-2xl border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-3.5 py-2.5 text-xs text-red-200"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </p>
          )}

          <ul className="mt-4 space-y-3">
            {addons.map((addon) => (
              <AddonRow
                key={addon.manifestUrl}
                addon={addon}
                removing={confirmRemove === addon.manifestUrl}
                refreshing={refreshingUrl === addon.manifestUrl}
                onRefresh={refreshAddon}
                onRemoveToggle={handleRemoveToggle}
              />
            ))}
          </ul>
          {addons.length === 0 && (
            <p className="mt-4 text-xs text-[var(--color-dim)]">
              No addons yet — Home displays the built-in demo catalog meanwhile.
            </p>
          )}
        </section>

        {/* Nuvio Sync */}
        <section className={CARD_CLASS} aria-labelledby="nuvio-account-heading">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <User className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
              <h2 id="nuvio-account-heading" className="text-base font-semibold">
                Nuvio Sync
              </h2>
            </div>
            {!sync.session && (
              <button
                type="button"
                onClick={() => setSyncOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3 py-1.5 text-xs font-medium text-[var(--color-text)]"
              >
                <span>{syncOpen ? 'Hide' : 'Sign in'}</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${syncOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>
            )}
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--color-dim)]">
            Sync addons, My List, watch progress, and history with the official Nuvio apps.
            Works locally without an account; demo items are never synced.
          </p>

          {!sync.session ? (
            syncOpen && (
              <form
                className="mt-4 space-y-3 border-t border-[var(--color-line)] pt-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleAuth('in');
                }}
              >
                <label className="block">
                  <span className="mb-1 block text-xs text-[var(--color-dim)]">Email</span>
                  <input
                    type="email"
                    autoComplete="email"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={syncEmail}
                    onChange={(e) => setSyncEmail(e.target.value)}
                    required
                    placeholder="you@example.com"
                    className={INPUT_CLASS}
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs text-[var(--color-dim)]">Password</span>
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={syncPassword}
                    onChange={(e) => setSyncPassword(e.target.value)}
                    required
                    placeholder="Your Nuvio account password"
                    className={INPUT_CLASS}
                  />
                </label>
                <div className="flex flex-wrap gap-2.5 pt-1">
                  <button
                    type="submit"
                    disabled={authBusy || !syncEmail.trim() || !syncPassword}
                    className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-accent)] px-5 text-sm font-semibold text-[var(--color-accent-ink)] disabled:opacity-40"
                  >
                    {authBusy ? 'Connecting...' : 'Sign in'}
                  </button>
                  <button
                    type="button"
                    disabled={authBusy || !syncEmail.trim() || !syncPassword}
                    onClick={() => void handleAuth('up')}
                    className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-line)] bg-[var(--color-surface-2)] px-5 text-sm font-medium text-[var(--color-text)] disabled:opacity-40"
                  >
                    Create account
                  </button>
                </div>
              </form>
            )
          ) : (
            <div className="mt-4 overflow-hidden rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-2)] p-3.5">
              <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-2">
                <p className="flex min-w-0 flex-1 items-start gap-1.5 text-sm font-medium text-emerald-300 sm:items-center">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 sm:mt-0" aria-hidden="true" />
                  <span className="min-w-0 break-all">
                    Connected{sync.session.email ? ` as ${sync.session.email}` : ''}
                  </span>
                </p>
                <span className="shrink-0 text-[11px] text-[var(--color-dim)]">
                  {sync.lastSyncAt
                    ? `Synced ${new Date(sync.lastSyncAt).toLocaleTimeString()}`
                    : 'Not synced yet'}
                </span>
              </div>

              <div className="mt-3">
                <p className="mb-1.5 text-xs text-[var(--color-dim)]">Profile</p>
                <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Sync profile">
                  {(sync.profiles.length > 0
                    ? sync.profiles
                    : [{ profile_index: sync.profileId, name: `Profile ${sync.profileId}` }]
                  ).map((p) => {
                    const selected = sync.profileId === p.profile_index;
                    return (
                      <button
                        key={p.profile_index}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setActiveProfile(p.profile_index)}
                        className={`inline-flex min-h-[36px] items-center rounded-full px-3.5 text-xs font-semibold transition ${
                          selected
                            ? 'bg-[var(--color-accent)] text-[var(--color-accent-ink)]'
                            : 'border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-text)]'
                        }`}
                      >
                        {p.name || `Profile ${p.profile_index}`}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-2.5">
                <button
                  type="button"
                  disabled={sync.busy}
                  onClick={() => void pullDeltasNow()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-[var(--color-accent)] px-4 text-xs font-semibold text-[var(--color-accent-ink)] disabled:opacity-40"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${sync.busy ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  {sync.busy ? 'Syncing...' : 'Sync now'}
                </button>
                <button
                  type="button"
                  onClick={() => void signOut()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-[var(--color-line)] bg-[var(--color-surface)] px-4 text-xs font-medium text-[var(--color-text)]"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  Disconnect
                </button>
              </div>
            </div>
          )}

          {authMsg && (
            <p
              role="status"
              className="mt-3 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3.5 py-2.5 text-xs text-[var(--color-text)]"
            >
              {authMsg}
            </p>
          )}
          {sync.error && (
            <p
              role="alert"
              className="mt-3 flex items-center gap-2 rounded-2xl border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-3.5 py-2.5 text-xs text-red-200"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{sync.error}</span>
            </p>
          )}

          <details
            className="mt-3"
            open={customSyncOpen}
            onToggle={(e) => {
              const open = e.currentTarget.open;
              setCustomSyncOpen(open);
              if (open) setCustomSyncMounted(true);
            }}
          >
            <summary className="inline-flex min-h-[36px] cursor-pointer items-center text-xs font-medium text-[var(--color-dim)] hover:text-[var(--color-text)]">
              Custom sync server (advanced)
            </summary>
            {customSyncMounted && (
              <CustomSyncServer
                configUrl={sync.config.url}
                initialUrl={sync.config.url}
                initialAnonKey={sync.config.anonKey}
                hasSession={Boolean(sync.session)}
                onSaved={handleAuthMsg}
              />
            )}
          </details>
        </section>

        {/* Install on iPhone */}
        <section className={CARD_CLASS} aria-labelledby="install-heading">
          <div className="flex items-center gap-2.5">
            <Smartphone className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2 id="install-heading" className="text-base font-semibold">
              Install on iPhone
            </h2>
          </div>
          {standalone ? (
            <p className="mt-3 flex items-center gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
              <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Nuvio is installed on your Home Screen and launches full-screen.</span>
            </p>
          ) : (
            <ol className="mt-3 space-y-2 text-xs leading-relaxed text-[var(--color-dim)]">
              <li className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3.5 py-2.5">
                1. Open this page in <strong className="text-[var(--color-text)]">Safari</strong>
                {ios ? '' : ' (on iPhone)'} and tap <strong className="text-[var(--color-text)]">Share</strong>.
              </li>
              <li className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3.5 py-2.5">
                2. Tap <strong className="text-[var(--color-text)]">Add to Home Screen</strong>.
              </li>
              <li className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-2)] px-3.5 py-2.5">
                3. Tap <strong className="text-[var(--color-text)]">Add</strong> for full-screen playback and persistent storage.
              </li>
            </ol>
          )}
        </section>

        {/* In-Browser Streaming Server (Unkernel · Chrome) */}
        <UnkernelSection onMessage={handleMessage} />

        {/* Streaming Server (Torrent Playback) */}
        <StreamingServerSection />

        {/* Advanced: CORS / DNS proxy */}
        <ProxySection onMessage={handleMessage} />

        {/* Library data */}
        <section className={CARD_CLASS} aria-labelledby="library-heading">
          <div className="flex items-center gap-2.5">
            <Database className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2 id="library-heading" className="text-base font-semibold">
              Local Library Data
            </h2>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--color-dim)]">
            My List, history, and watch progress are stored in this browser. Export a backup
            before switching devices.
          </p>
          <div className="mt-3.5 flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={onExport}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-full border border-[var(--color-line)] bg-[var(--color-surface-2)] px-4 text-xs font-medium text-[var(--color-text)]"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Export backup
            </button>
            <button
              type="button"
              onClick={() => importRef.current?.click()}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-full border border-[var(--color-line)] bg-[var(--color-surface-2)] px-4 text-xs font-medium text-[var(--color-text)]"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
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
              className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-full px-4 text-xs font-medium transition ${
                confirmClear
                  ? 'bg-red-500 text-white'
                  : 'border border-[var(--color-line)] bg-[var(--color-surface-2)] text-[var(--color-dim)] hover:text-[var(--color-text)]'
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              {confirmClear ? 'Tap again to erase' : 'Erase library'}
            </button>
          </div>
        </section>

        {/* About */}
        <section className={CARD_CLASS} aria-labelledby="about-heading">
          <div className="flex items-center gap-2.5">
            <Info className="h-5 w-5 text-[var(--color-accent)]" aria-hidden="true" />
            <h2 id="about-heading" className="text-base font-semibold">
              About Nuvio Web
            </h2>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--color-dim)]">
            Nuvio Web is an open-source media client. It hosts no content: your addons provide
            catalogs, details, streams, and subtitles. Direct links play in-browser; raw torrent
            streams cannot run in a browser.
          </p>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="mt-3 inline-flex min-h-[40px] items-center gap-1 text-xs font-semibold text-[var(--color-accent)]"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            Back to Home
          </button>
        </section>
      </div>
    </main>
  );
}
