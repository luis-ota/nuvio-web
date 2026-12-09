import { useSyncExternalStore } from 'react';
import type { KernelInstance } from 'unkernel/web';
import { setRuntimeStreamingServer } from './addon-client';

export type UnkernelStatus = 'idle' | 'booting' | 'installing' | 'running' | 'error';

export interface UnkernelState {
  status: UnkernelStatus;
  stage: string;
  logs: string[];
  error: string | null;
  serverUrl: string | null;
}

const WISP_URL_KEY = 'nuvio-web.v1.unkernelWispUrl';
const LEGACY_LOCALHOST_WISP = 'wss://wisp.unkernel.dev:6680/';
export const DEFAULT_WISP_URL = 'wss://anura.pro/';
export const DEFAULT_WISP_FALLBACKS = [
  'wss://anura.pro/',
  'wss://anura.pro/wisp/',
  'wss://wisp.mercurywork.shop/',
  'wss://wisp.unkernel.dev:6680/',
] as const;
const GUEST_PORT = 11470;
const MAX_LOGS = 80;
// Guest bundle upload: the stdin pipe is local, so one write covers most of
// the ~395 KB server instead of one awaited round trip per 16 KB.
const UPLOAD_CHUNK_SIZE = 256 * 1024;
// Service-worker relay coalescing: accumulate guest stream chunks into one
// postMessage per pull (up to this size) instead of one tiny message each.
const RELAY_COALESCE_TARGET_BYTES = 256 * 1024;
const RELAY_COALESCE_WAIT_MS = 2;
const RELAY_COALESCE_TIMEOUT = { kind: 'coalesce-timeout' } as const;
// /settings probe after the guest READY signal: short first retry, then backoff.
const PROBE_FIRST_DELAY_MS = 100;
const PROBE_MAX_DELAY_MS = 1000;
const PROBE_DEADLINE_MS = 8000;

let state: UnkernelState = {
  status: 'idle',
  stage: '',
  logs: [],
  error: null,
  serverUrl: null,
};

const listeners = new Set<() => void>();
let activeVm: KernelInstance | null = null;
let swMessageHandler: ((event: MessageEvent) => void) | null = null;
let startPromise: Promise<void> | null = null;

// Guest server bundle bytes, kept in memory for repeat boots in this page
// session and in Cache Storage between page loads (see fetchGuestBundleBytes).
const BUNDLE_CACHE_NAME = 'nuvio-web-guest-bundle-v1';
let cachedBundleBytes: Uint8Array | null = null;
let cachedBundlePromise: Promise<Uint8Array> | null = null;

function notify(): void {
  listeners.forEach((fn) => fn());
}

function setState(patch: Partial<UnkernelState>): void {
  state = { ...state, ...patch };
  notify();
}

function appendLog(line: string): void {
  const cleaned = line.replace(/\r/g, '').trimEnd();
  if (!cleaned) return;
  const next = [...state.logs, ...cleaned.split('\n')].slice(-MAX_LOGS);
  setState({ logs: next });
}

export function isUnkernelSupported(): boolean {
  if (typeof window === 'undefined' || typeof WebAssembly === 'undefined') return false;
  const hasJspi =
    typeof (WebAssembly as unknown as { Suspending?: unknown }).Suspending === 'function';
  const hasSw = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
  return hasJspi && hasSw;
}

export function getWispUrl(): string {
  try {
    const saved = localStorage.getItem(WISP_URL_KEY);
    if (!saved) return DEFAULT_WISP_URL;
    const isLocalhost =
      typeof window !== 'undefined' && window.location.hostname === 'localhost';
    if (!isLocalhost && saved === LEGACY_LOCALHOST_WISP) {
      return DEFAULT_WISP_URL;
    }
    return saved;
  } catch {
    return DEFAULT_WISP_URL;
  }
}

export function getWispServerList(): string[] {
  let saved = '';
  try {
    saved = localStorage.getItem(WISP_URL_KEY) ?? '';
  } catch {
    saved = '';
  }
  const isLocalhost =
    typeof window !== 'undefined' && window.location.hostname === 'localhost';
  const useSaved =
    Boolean(saved) && (isLocalhost || saved !== LEGACY_LOCALHOST_WISP);

  const ordered: string[] = [];
  const seen = new Set<string>();
  const add = (url: string) => {
    const trimmed = url.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    ordered.push(trimmed);
  };

  if (useSaved) {
    add(saved);
  }
  for (const fallback of DEFAULT_WISP_FALLBACKS) {
    if (!isLocalhost && fallback === LEGACY_LOCALHOST_WISP) continue;
    add(fallback);
  }
  if (isLocalhost) {
    add(LEGACY_LOCALHOST_WISP);
  }
  return ordered;
}

export function setWispUrl(url: string): void {
  const trimmed = url.trim();
  try {
    if (!trimmed) {
      localStorage.removeItem(WISP_URL_KEY);
      return;
    }
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return;
    localStorage.setItem(WISP_URL_KEY, parsed.toString());
  } catch {
    /* ignore invalid URL or unavailable storage */
  }
}

export function getUnkernelState(): UnkernelState {
  return state;
}

export function useUnkernelState(): UnkernelState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getUnkernelState,
    getUnkernelState,
  );
}

function attachServiceWorkerRelay(vm: KernelInstance): void {
  if (swMessageHandler) {
    navigator.serviceWorker.removeEventListener('message', swMessageHandler);
  }
  swMessageHandler = (event: MessageEvent) => {
    const data = event.data as
      | {
          type?: string;
          port?: number;
          path?: string;
          method?: string;
          headers?: Array<[string, string]>;
        }
      | undefined;
    if (!data || data.type !== 'unkernel:fetch') return;
    const replyPort = event.ports[0];
    if (!replyPort) return;

    const targetPort = data.port ?? GUEST_PORT;
    const targetPath = data.path ?? '/';
    const reqHeaders = new Headers(data.headers ?? []);
    let cancelled = false;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    // Outstanding SW pulls. One 'more' produces one chunk message, but if the
    // worker ever posts several pulls without waiting (coalesced pulls), they
    // queue here instead of being dropped, one chunk per pull.
    let demand = 0;
    let pumping = false;
    // A read that lost the coalescing race stays pending for the next pump,
    // so no bytes are ever issued twice or lost.
    let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;

    // Produce at most one chunk message (plus 'end' when the body finishes).
    // Accumulates already-arriving chunks up to RELAY_COALESCE_TARGET_BYTES so
    // a steady stream crosses the SW boundary in large transfers, not one
    // small postMessage per guest chunk. Returns true when the stream is over.
    const pumpOnce = async (): Promise<boolean> => {
      const activeReader = reader;
      if (!activeReader || cancelled) return false;
      const parts: Uint8Array[] = [];
      let total = 0;
      let ended = false;
      try {
        while (!cancelled) {
          const readPromise = pendingRead ?? activeReader.read();
          pendingRead = null;
          let result: ReadableStreamReadResult<Uint8Array>;
          if (parts.length > 0 && total < RELAY_COALESCE_TARGET_BYTES) {
            // More data may already be on its way; give it a brief moment to
            // join this message, then flush what we have either way.
            let timer = 0;
            const outcome: ReadableStreamReadResult<Uint8Array> | typeof RELAY_COALESCE_TIMEOUT =
              await Promise.race([
                readPromise,
                new Promise<typeof RELAY_COALESCE_TIMEOUT>((resolve) => {
                  timer = window.setTimeout(() => resolve(RELAY_COALESCE_TIMEOUT), RELAY_COALESCE_WAIT_MS);
                }),
              ]);
            window.clearTimeout(timer);
            if (outcome === RELAY_COALESCE_TIMEOUT) {
              pendingRead = readPromise;
              break;
            }
            result = outcome as ReadableStreamReadResult<Uint8Array>;
          } else {
            result = await readPromise;
          }
          if (result.done) {
            ended = true;
            break;
          }
          parts.push(result.value);
          total += result.value.byteLength;
          if (total >= RELAY_COALESCE_TARGET_BYTES) break;
        }
      } catch (err) {
        if (!cancelled) {
          try {
            replyPort.postMessage({
              t: 'error',
              status: 502,
              message: err instanceof Error ? err.message : 'Stream read failed',
            });
            replyPort.close();
          } catch {
            /* port already gone */
          }
        }
        return true;
      }
      if (cancelled) return true;
      if (parts.length > 0) {
        let payload: ArrayBuffer;
        if (parts.length === 1) {
          const only = parts[0];
          payload = only.buffer.slice(only.byteOffset, only.byteOffset + only.byteLength) as ArrayBuffer;
        } else {
          const merged = new Uint8Array(total);
          let offset = 0;
          for (const part of parts) {
            merged.set(part, offset);
            offset += part.byteLength;
          }
          payload = merged.buffer as ArrayBuffer;
        }
        try {
          replyPort.postMessage({ t: 'chunk', data: payload }, [payload]);
        } catch {
          return true;
        }
      }
      if (ended) {
        try {
          replyPort.postMessage({ t: 'end' });
          replyPort.close();
        } catch {
          /* port already gone */
        }
        return true;
      }
      return false;
    };

    const pumpLoop = async (): Promise<void> => {
      if (pumping) return;
      pumping = true;
      try {
        while (!cancelled && demand > 0 && reader) {
          demand -= 1;
          const ended = await pumpOnce();
          if (ended) {
            demand = 0;
            break;
          }
        }
      } finally {
        pumping = false;
      }
    };

    replyPort.onmessage = (msg: MessageEvent) => {
      const cmd = msg.data as { t?: string } | undefined;
      if (!cmd) return;
      if (cmd.t === 'more') {
        demand += 1;
        void pumpLoop();
      } else if (cmd.t === 'cancel') {
        cancelled = true;
        demand = 0;
        void reader?.cancel().catch(() => undefined);
        try {
          replyPort.close();
        } catch {
          /* port already gone */
        }
      }
    };

    replyPort.postMessage({ t: 'accept' });

    void vm
      .fetch(`http://127.0.0.1:${targetPort}${targetPath}`, {
        method: data.method ?? 'GET',
        headers: reqHeaders,
      })
      .then((res) => {
        if (cancelled) return;
        const headers: Array<[string, string]> = [];
        res.headers.forEach((v, k) => headers.push([k, v]));
        reader = res.body ? res.body.getReader() : null;
        replyPort.postMessage({
          t: 'head',
          status: res.status,
          statusText: res.statusText,
          headers,
        });
        if (!reader) {
          replyPort.postMessage({ t: 'end' });
          replyPort.close();
        } else {
          // Flush any pull that arrived before the reader existed.
          void pumpLoop();
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        replyPort.postMessage({
          t: 'error',
          status: 502,
          message: err instanceof Error ? err.message : 'Guest fetch failed',
        });
        replyPort.close();
      });
  };
  navigator.serviceWorker.addEventListener('message', swMessageHandler);
}

async function ensureServiceWorkerReady(): Promise<void> {
  const reg = await navigator.serviceWorker.register('./sw.js');
  await reg.update().catch(() => undefined);
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    // Wait briefly for clients.claim() after first install
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, 1500);
      const onChange = () => {
        window.clearTimeout(timer);
        navigator.serviceWorker.removeEventListener('controllerchange', onChange);
        resolve();
      };
      navigator.serviceWorker.addEventListener('controllerchange', onChange);
    });
  }
}

// Guest bundle bytes for one boot. Repeat boots reuse the in-memory copy,
// then the Cache Storage copy, so the ~395 KB file is not refetched every
// boot; a cache hit still revalidates in the background and the fresh bytes
// land in memory (and the cache) for the next boot. Every cache failure
// (private mode, quota, purged by a service-worker update) falls back to a
// plain network fetch. Only ever called from startUnkernelServer, i.e. after
// the user taps Start in a JSPI-capable browser — never on page load.
async function fetchGuestBundleBytes(bundleUrl: string): Promise<Uint8Array> {
  if (cachedBundleBytes) return cachedBundleBytes;
  if (cachedBundlePromise) return cachedBundlePromise;

  cachedBundlePromise = (async (): Promise<Uint8Array> => {
    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(BUNDLE_CACHE_NAME);
        const cached = await cache.match(bundleUrl);
        if (cached) {
          const bytes = new Uint8Array(await cached.arrayBuffer());
          if (bytes.byteLength > 0) {
            cachedBundleBytes = bytes;
            void (async () => {
              try {
                const freshRes = await fetch(bundleUrl);
                if (!freshRes.ok) return;
                const freshBytes = new Uint8Array(await freshRes.arrayBuffer());
                if (freshBytes.byteLength === 0) return;
                cachedBundleBytes = freshBytes;
                await cache.put(bundleUrl, new Response(freshBytes.slice()));
              } catch {
                /* revalidation is best-effort */
              }
            })();
            return bytes;
          }
        }
      } catch {
        /* cache unavailable: fall through to the network fetch */
      }
    }

    const bundleRes = await fetch(bundleUrl);
    if (!bundleRes.ok) {
      throw new Error(`Failed to fetch guest server bundle (${bundleRes.status}).`);
    }
    const bytes = new Uint8Array(await bundleRes.arrayBuffer());
    cachedBundleBytes = bytes;
    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(BUNDLE_CACHE_NAME);
        await cache.put(bundleUrl, new Response(bytes.slice()));
      } catch {
        /* caching is best-effort */
      }
    }
    return bytes;
  })();

  try {
    return await cachedBundlePromise;
  } finally {
    cachedBundlePromise = null;
  }
}

export async function startUnkernelServer(): Promise<void> {
  if (state.status === 'running' && activeVm) return;
  if (startPromise) return startPromise;

  startPromise = (async () => {
    if (!isUnkernelSupported()) {
      const msg =
        'In-browser Linux VM requires Chrome or Edge 137+ with WebAssembly JSPI support.';
      setState({ status: 'error', stage: 'Unsupported browser', error: msg });
      throw new Error(msg);
    }

    setState({
      status: 'booting',
      stage: 'Registering Service Worker relay...',
      logs: [],
      error: null,
      serverUrl: null,
    });

    try {
      // Kick off every independent boot input now, overlapping instead of
      // awaiting one after another: service-worker registration, the guest
      // bundle fetch, and the lazy WASM module import. This runs only after
      // the JSPI check above (i.e. after the user taps Start), so browsers
      // without support still download nothing. The noop catches keep a
      // promise that loses the race to an earlier failure from surfacing as
      // an unhandled rejection; each await below still sees the real error.
      const bundleUrl = new URL('./unkernel/nuvio-stream-server.cjs', window.location.href).href;
      const bundlePromise = fetchGuestBundleBytes(bundleUrl);
      void bundlePromise.catch(() => undefined);
      const serviceWorkerPromise = ensureServiceWorkerReady();
      void serviceWorkerPromise.catch(() => undefined);
      const unkernelPromise = import('unkernel/web');
      void unkernelPromise.catch(() => undefined);

      setState({ stage: 'Loading Unkernel WebAssembly module...' });
      const unkernel = await unkernelPromise;

      const wispServers = getWispServerList();
      const distroUrl = new URL('./unkernel/alpine.erofs', window.location.href).href;
      appendLog(`Booting Alpine Linux (Wisp: ${wispServers.join(', ')})...`);

      // wispBackend connects to every URL in the pool at once and the first
      // completed handshake wins (the losers are closed), so no racing or
      // sequential fallback is needed on this side.
      const net = unkernel.wispBackend(wispServers, {
        log: (m) => appendLog(m.startsWith('[') ? m : `[net] ${m}`),
      });

      const vm = await unkernel.createKernel({
        distro: distroUrl,
        // Persistent data disk: with a kwdata disk attached, rootfs changes
        // (the nodejs apk install) persist in IndexedDB per distro, so later
        // boots skip the ~20s over-Wisp apk download entirely. Optional: if
        // another tab holds the disk lock the spec is skipped and boot falls
        // back to installing nodejs as before.
        disks: [{ kind: 'data', template: 'bundled', backend: 'idb', optional: true }],
        net,
        onProgress: (p) => {
          if ('total' in p && typeof p.total === 'number' && p.total > 0) {
            const pct = Math.min(100, Math.round((p.loaded / p.total) * 100));
            setState({ stage: `Downloading kernel (${pct}%)...` });
          } else if ('stage' in p && p.stage) {
            setState({ stage: `Booting kernel (${p.stage})...` });
          }
        },
      });

      activeVm = vm;
      attachServiceWorkerRelay(vm);
      appendLog('Alpine Linux booted.');

      void vm.exited.then((exit) => {
        if (activeVm === vm) {
          activeVm = null;
          setRuntimeStreamingServer(null);
          if (state.status !== 'idle') {
            setState({
              status: 'idle',
              stage: `VM exited (${exit.kind})`,
              serverUrl: null,
            });
          }
        }
      });

      // Upload the pre-bundled server in its own guest session, in parallel
      // with the apk install below. Each spawn/exec is an independent guest
      // session, the bundle bytes were already fetched while the kernel
      // booted, and during apk the guest is mostly waiting on the network —
      // so the stdin writes ride along instead of queueing behind the install.
      const uploadPromise = (async (): Promise<void> => {
        const bundleBytes = await bundlePromise;
        appendLog(`Uploading nuvio-stream-server.cjs (${Math.round(bundleBytes.byteLength / 1024)} KB)...`);
        const writeProc = await vm.spawn(
          'sh',
          ['-c', 'mkdir -p /tmp/nuvio-server && cat > /tmp/nuvio-server/nuvio-stream-server.cjs'],
          { pty: false, user: 'root' },
        );
        void writeProc.stdout.cancel().catch(() => undefined);
        let writeErr = '';
        const writeErrPromise = (async () => {
          const dec = new TextDecoder();
          const reader = writeProc.stderr.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            writeErr += dec.decode(value, { stream: true });
          }
        })();
        const writer = writeProc.stdin.getWriter();
        for (let offset = 0; offset < bundleBytes.byteLength; offset += UPLOAD_CHUNK_SIZE) {
          await writer.write(bundleBytes.subarray(offset, offset + UPLOAD_CHUNK_SIZE));
        }
        await writer.close();
        const [writeEnd] = await Promise.all([writeProc.ended, writeErrPromise]);
        if (writeEnd.type !== 'exit' || writeEnd.code !== 0) {
          throw new Error(
            `Failed to upload server bundle${writeErr ? `: ${writeErr.trim()}` : '.'}`,
          );
        }
      })();
      void uploadPromise.catch(() => undefined);

      setState({
        status: 'installing',
        stage: 'Preparing Node.js in Alpine guest...',
      });

      // Fast path: with the persistent data disk attached, nodejs installed by
      // a previous boot is still there - skip the apk download entirely.
      let nodePresent = false;
      try {
        const nodeCheck = await vm.exec('node', ['--version'], { user: 'root' });
        nodePresent = nodeCheck.exitCode === 0;
        if (nodePresent) appendLog(`Node.js already installed (${nodeCheck.stdout.trim()}).`);
      } catch {
        nodePresent = false;
      }
      if (!nodePresent) appendLog('Installing nodejs via apk...');
      const apkRes = nodePresent
        ? null
        : await vm.exec('apk', ['add', '--no-cache', 'nodejs'], {
            user: 'root',
          });
      if (apkRes?.stdout) appendLog(apkRes.stdout);
      if (apkRes?.stderr) appendLog(apkRes.stderr);
      if (apkRes !== null && apkRes.exitCode !== 0) {
        const lastLine =
          (apkRes.stderr || apkRes.stdout || '')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .pop() || '';
        const detail = lastLine ? ` (${lastLine})` : '';
        throw new Error(
          `apk add nodejs failed (code ${apkRes.exitCode ?? 'unknown'})${detail}. Wisp proxy rejected or unreachable — works on http://localhost or with a custom wss:// Wisp proxy URL.`,
        );
      }

      await uploadPromise;

      setState({ stage: 'Starting in-browser torrent server...' });
      const proc = await vm.spawn('node', ['/tmp/nuvio-server/nuvio-stream-server.cjs'], {
        pty: false,
        cwd: '/tmp/nuvio-server',
        user: 'root',
      });
      const outDecoder = new TextDecoder();
      const errDecoder = new TextDecoder();
      let stderrBuf = '';

      await new Promise<void>((resolveReady, rejectReady) => {
        let settled = false;
        const timer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          rejectReady(
            new Error(
              `Guest Node server did not emit ready signal within 45s.${stderrBuf ? ` (${stderrBuf.trim().split('\n').pop()})` : ''}`,
            ),
          );
        }, 45000);

        const finishOk = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          resolveReady();
        };

        const finishErr = (msg: string) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          rejectReady(new Error(msg));
        };

        void (async () => {
          let stdoutAcc = '';
          const reader = proc.stdout.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const text = outDecoder.decode(value, { stream: true });
            appendLog(text);
            stdoutAcc += text;
            if (stdoutAcc.includes('NUVIO_STREAM_SERVER_READY')) {
              finishOk();
            }
          }
        })();

        void (async () => {
          const reader = proc.stderr.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const text = errDecoder.decode(value, { stream: true });
            stderrBuf += text;
            appendLog(text);
          }
        })();

        void proc.ended.then((endInfo) => {
          const lastErr = stderrBuf.trim().split('\n').filter(Boolean).pop();
          const codeLabel =
            endInfo.type === 'exit'
              ? `code ${endInfo.code}`
              : endInfo.type === 'signal'
                ? `signal ${endInfo.signal}`
                : endInfo.type;
          finishErr(
            `Guest Node server exited early (${codeLabel})${lastErr ? `: ${lastErr}` : '.'}`,
          );
        });
      });

      const serverUrl = new URL(`./__unkernel__/${GUEST_PORT}`, window.location.href).href.replace(
        /\/+$/,
        '',
      );

      // The service worker has been registering since boot start; by now it
      // is ready, and the relay must be controlling the page before probing.
      await serviceWorkerPromise;
      appendLog('Service worker relay ready.');

      // The guest READY signal already means the server is listening, so this
      // probe normally succeeds on the first try. Short first retries catch
      // a slow listen quickly; the backoff keeps a stubborn guest from being
      // hammered through the relay.
      let ready = false;
      let delayMs = PROBE_FIRST_DELAY_MS;
      const probeStartedAt = Date.now();
      while (!ready && Date.now() - probeStartedAt < PROBE_DEADLINE_MS) {
        try {
          const probe = await fetch(`${serverUrl}/settings`);
          if (probe.ok) {
            ready = true;
            break;
          }
        } catch {
          /* wait for server listen */
        }
        await new Promise((r) => window.setTimeout(r, delayMs));
        delayMs = Math.min(delayMs * 2, PROBE_MAX_DELAY_MS);
      }

      if (!ready) {
        throw new Error('Guest streaming server did not respond to /settings.');
      }

      setRuntimeStreamingServer(serverUrl);
      setState({
        status: 'running',
        stage: 'Running (127.0.0.1:11470 in VM)',
        serverUrl,
        error: null,
      });
      appendLog(`Streaming server active at ${serverUrl}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start Unkernel VM.';
      appendLog(`Error: ${msg}`);
      setRuntimeStreamingServer(null);
      if (activeVm) {
        await activeVm.stop().catch(() => undefined);
        activeVm = null;
      }
      setState({
        status: 'error',
        stage: 'Failed',
        error: msg,
        serverUrl: null,
      });
      throw err;
    }
  })().finally(() => {
    startPromise = null;
  });

  return startPromise;
}

export async function stopUnkernelServer(): Promise<void> {
  if (swMessageHandler && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.removeEventListener('message', swMessageHandler);
    swMessageHandler = null;
  }
  setRuntimeStreamingServer(null);
  const vm = activeVm;
  activeVm = null;
  if (vm) {
    await vm.stop().catch(() => undefined);
  }
  setState({
    status: 'idle',
    stage: '',
    error: null,
    serverUrl: null,
  });
}
