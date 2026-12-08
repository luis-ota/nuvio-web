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
    let pulling = false;

    const pumpNext = async () => {
      if (!reader || pulling || cancelled) return;
      pulling = true;
      try {
        const { done, value } = await reader.read();
        if (cancelled) return;
        if (done) {
          replyPort.postMessage({ t: 'end' });
          replyPort.close();
          return;
        }
        const copy = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
        replyPort.postMessage({ t: 'chunk', data: copy }, [copy]);
      } catch (err) {
        if (!cancelled) {
          replyPort.postMessage({
            t: 'error',
            status: 502,
            message: err instanceof Error ? err.message : 'Stream read failed',
          });
          replyPort.close();
        }
      } finally {
        pulling = false;
      }
    };

    replyPort.onmessage = (msg: MessageEvent) => {
      const cmd = msg.data as { t?: string } | undefined;
      if (!cmd) return;
      if (cmd.t === 'more') {
        void pumpNext();
      } else if (cmd.t === 'cancel') {
        cancelled = true;
        void reader?.cancel().catch(() => undefined);
        replyPort.close();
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
      await ensureServiceWorkerReady();
      appendLog('Service worker relay ready.');

      setState({ stage: 'Loading Unkernel WebAssembly module...' });
      const unkernel = await import('unkernel/web');

      const wispServers = getWispServerList();
      const distroUrl = new URL('./unkernel/alpine.erofs', window.location.href).href;
      appendLog(`Booting Alpine Linux (Wisp: ${wispServers.join(', ')})...`);

      const net = unkernel.wispBackend(wispServers, {
        log: (m) => appendLog(m.startsWith('[') ? m : `[net] ${m}`),
      });

      const vm = await unkernel.createKernel({
        distro: distroUrl,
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

      setState({
        status: 'installing',
        stage: 'Installing Node.js in Alpine guest...',
      });

      appendLog('Installing nodejs via apk...');
      const apkRes = await vm.exec('apk', ['add', '--no-cache', 'nodejs'], {
        user: 'root',
      });
      if (apkRes.stdout) appendLog(apkRes.stdout);
      if (apkRes.stderr) appendLog(apkRes.stderr);
      if (apkRes.exitCode !== 0) {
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

      setState({ stage: 'Uploading pre-bundled torrent server...' });
      const bundleUrl = new URL('./unkernel/nuvio-stream-server.cjs', window.location.href).href;
      const bundleRes = await fetch(bundleUrl);
      if (!bundleRes.ok) {
        throw new Error(`Failed to fetch guest server bundle (${bundleRes.status}).`);
      }
      const bundleBytes = new Uint8Array(await bundleRes.arrayBuffer());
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
      const CHUNK_SIZE = 16384;
      for (let offset = 0; offset < bundleBytes.byteLength; offset += CHUNK_SIZE) {
        await writer.write(bundleBytes.subarray(offset, offset + CHUNK_SIZE));
      }
      await writer.close();
      const [writeEnd] = await Promise.all([writeProc.ended, writeErrPromise]);
      if (writeEnd.type !== 'exit' || writeEnd.code !== 0) {
        throw new Error(
          `Failed to upload server bundle${writeErr ? `: ${writeErr.trim()}` : '.'}`,
        );
      }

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

      let ready = false;
      for (let i = 0; i < 10; i++) {
        try {
          const probe = await fetch(`${serverUrl}/settings`);
          if (probe.ok) {
            ready = true;
            break;
          }
        } catch {
          /* wait for server listen */
        }
        await new Promise((r) => window.setTimeout(r, 500));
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
