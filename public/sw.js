/* Nuvio Web service worker.
   Rules:
   - Relay /__unkernel__/<port>/<path> requests (including Range / 206 video
     seeking) to the active window running the unkernel VM.
   - Never cache streams, media segments, Range requests, or addon API calls.
   - Cache the app shell and poster images only in production (skip localhost dev
     so Vite HMR is unaffected). */
const CACHE = 'nuvio-web-v3';
const SHELL = ['./', './index.html', './manifest.webmanifest'];
const UNKERNEL_RE = /(?:^|\/)__unkernel__\/(\d{1,5})(\/.*)?$/;
const ACCEPT_MS = 5000;
const HEAD_MS = 60000;

self.addEventListener('install', (event) => {
  self.skipWaiting();
  if (self.location.hostname === 'localhost' || self.location.hostname === '127.0.0.1') {
    return;
  }
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .catch(() => undefined),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function isStreamRequest(url) {
  return (
    /\.(m3u8|mpd|mp4|mkv|webm|mov|m4v|aac|mp3|ts)(\?|#|$)/i.test(url.pathname) ||
    url.pathname.includes('/stream/') ||
    url.pathname.includes('.m3u8')
  );
}

function relayUnkernel(event, port, path) {
  const req = event.request;
  return new Promise(async (resolve) => {
    let settled = false;
    let owner = null;
    let ctrl = null;
    let wake = null;
    let timer = null;
    const ports = [];

    const finish = (response) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(response);
    };

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      for (const p of ports) {
        try {
          p.close();
        } catch {
          /* ignore */
        }
      }
      ports.length = 0;
    };

    const winClients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });
    if (winClients.length === 0) {
      finish(new Response('Unkernel VM window not found.', { status: 502 }));
      return;
    }

    const headers = [];
    req.headers.forEach((value, key) => {
      headers.push([key, value]);
    });

    timer = setTimeout(() => {
      cleanup();
      finish(new Response('Unkernel VM did not accept the request.', { status: 502 }));
    }, ACCEPT_MS);

    for (const client of winClients) {
      const mc = new MessageChannel();
      ports.push(mc.port1);
      mc.port1.onmessage = (msgEvent) => {
        const d = msgEvent.data;
        if (!d || typeof d.t !== 'string') return;

        if (!owner) {
          if (d.t !== 'accept') return;
          owner = mc.port1;
          for (const q of ports) {
            if (q !== owner) {
              try {
                q.close();
              } catch {
                /* ignore */
              }
            }
          }
          ports.length = 0;
          ports.push(owner);
          clearTimeout(timer);
          timer = setTimeout(() => {
            try {
              owner.postMessage({ t: 'cancel' });
            } catch {
              /* ignore */
            }
            cleanup();
            finish(new Response('Unkernel guest server timed out.', { status: 504 }));
          }, HEAD_MS);
          return;
        }

        if (mc.port1 !== owner) return;

        if (d.t === 'head') {
          clearTimeout(timer);
          const resHeaders = new Headers();
          if (Array.isArray(d.headers)) {
            for (const [k, v] of d.headers) {
              try {
                resHeaders.append(k, v);
              } catch {
                /* ignore invalid header */
              }
            }
          }
          const nullBody = d.status === 204 || d.status === 304 || req.method === 'HEAD';
          let stream = null;
          if (!nullBody) {
            stream = new ReadableStream({
              start(c) {
                ctrl = c;
              },
              pull() {
                owner.postMessage({ t: 'more' });
                return new Promise((r) => {
                  wake = r;
                });
              },
              cancel() {
                try {
                  owner.postMessage({ t: 'cancel' });
                } catch {
                  /* ignore */
                }
                ctrl = null;
                cleanup();
              },
            });
          }
          let res;
          try {
            res = new Response(stream, {
              status: d.status,
              statusText: d.statusText || '',
              headers: resHeaders,
            });
          } catch {
            res = new Response(stream, { status: d.status, headers: resHeaders });
          }
          finish(res);
          if (!stream) {
            try {
              owner.postMessage({ t: 'cancel' });
            } catch {
              /* ignore */
            }
            cleanup();
          }
        } else if (d.t === 'chunk' && ctrl) {
          ctrl.enqueue(new Uint8Array(d.data));
        } else if (d.t === 'end') {
          if (ctrl) {
            ctrl.close();
            ctrl = null;
          }
          cleanup();
        } else if (d.t === 'error') {
          if (ctrl) {
            ctrl.error(new Error(d.message || 'Unkernel stream error'));
            ctrl = null;
          } else {
            finish(new Response(d.message || 'Unkernel relay failed.', { status: d.status || 502 }));
          }
          cleanup();
        }

        if (wake) {
          const w = wake;
          wake = null;
          w();
        }
      };

      client.postMessage(
        {
          type: 'unkernel:fetch',
          port,
          path,
          method: req.method,
          headers,
        },
        [mc.port2],
      );
    }
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // In-browser Unkernel VM HTTP relay (must run before Range / stream bypass).
  if (url.origin === self.location.origin) {
    const match = UNKERNEL_RE.exec(url.pathname);
    if (match) {
      const port = Number(match[1]);
      const path = (match[2] || '/') + url.search;
      event.respondWith(relayUnkernel(event, port, path));
      return;
    }
  }

  // Never interfere with localhost Vite dev server / HMR.
  if (self.location.hostname === 'localhost' || self.location.hostname === '127.0.0.1') {
    return;
  }

  if (request.method !== 'GET') return;

  // Streams and media: always network, never cached.
  if (isStreamRequest(url) || request.headers.has('Range')) return;

  // Navigations: network-first, fall back to cached shell (offline SPA).
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches
            .open(CACHE)
            .then((cache) => cache.put('./index.html', copy))
            .catch(() => undefined);
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE);
          const cached = await cache.match('./index.html');
          return cached || Response.error();
        }),
    );
    return;
  }

  // Images (posters/backdrops): stale-while-revalidate.
  if (request.destination === 'image') {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const network = fetch(request)
          .then((response) => {
            if (response.ok) cache.put(request, response.clone());
            return response;
          })
          .catch(() => cached);
        return cached || network;
      }),
    );
    return;
  }

  // Static shell assets (same origin): cache-first, then network.
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) cache.put(request, response.clone());
        return response;
      }),
    );
  }
});
