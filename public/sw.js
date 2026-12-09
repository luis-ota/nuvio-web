/* Nuvio Web service worker.
   Rules:
   - Relay /__unkernel__/<port>/<path> requests (including Range / 206 video
     seeking) to the active window running the unkernel VM.
   - Never cache streams, media segments, Range requests, or addon API calls.
   - Cache the app shell and poster images only in production (skip localhost dev
     so Vite HMR is unaffected). Repeat visits stay instant via: precache +
     entry-asset warming from index.html, cache-first for hashed /assets/*,
     stale-while-revalidate for mutable statics and posters, and navigation
     preload where supported. Caches are split (shell / images / VM payload)
     so image pruning and VM payload size cannot evict the shell. */
const VERSION = 'v4';
const SHELL_CACHE = `nuvio-web-${VERSION}-shell`;
const IMAGE_CACHE = `nuvio-web-${VERSION}-images`;
const VM_CACHE = `nuvio-web-${VERSION}-vm`;
const CURRENT_CACHES = [SHELL_CACHE, IMAGE_CACHE, VM_CACHE];
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];
const UNKERNEL_RE = /(?:^|\/)__unkernel__\/(\d{1,5})(\/.*)?$/;
const ACCEPT_MS = 5000;
const HEAD_MS = 60000;
// Relay pipelining: keep up to RELAY_WINDOW chunks in flight page<->SW.
// The byte high-water mark caps how much the browser media pipeline can
// pull ahead of playback; the credit window caps queued chunk count even
// if the page coalesces reads into larger chunks.
const RELAY_WINDOW = 8;
const RELAY_HWM_BYTES = 1024 * 1024;
// Image/VM caches are count-capped (oldest-inserted pruned first) so their
// growth stays a few MB instead of unbounded. See putWithCap.
const MAX_IMAGE_ENTRIES = 200;
const IMAGE_PRUNE_TO = 150;
const MAX_VM_ENTRIES = 10;
const VM_PRUNE_TO = 5;
const imageCap = { count: null, max: MAX_IMAGE_ENTRIES, pruneTo: IMAGE_PRUNE_TO };
const vmCap = { count: null, max: MAX_VM_ENTRIES, pruneTo: VM_PRUNE_TO };

function isVmAssetPath(pathname) {
  const lower = pathname.toLowerCase();
  const base = lower.slice(lower.lastIndexOf('/') + 1);
  return (
    lower.endsWith('.wasm') ||
    base.startsWith('unkernel-') ||
    base.startsWith('kwvk-') ||
    base.startsWith('virgl-') ||
    base.startsWith('vk-shader-')
  );
}

function isCacheableResponse(response, allowOpaque) {
  if (!response) return false;
  if (response.status === 206) return false;
  if (allowOpaque) {
    // Poster <img> fetches are no-cors, so cross-origin posters arrive as
    // opaque status-0 responses; response.ok alone would never cache them.
    return response.ok || (response.type === 'opaque' && response.status === 0);
  }
  return response.ok && response.type !== 'opaque';
}

function extendLifetime(event, promise) {
  if (event && typeof event.waitUntil === 'function') {
    try {
      event.waitUntil(promise);
    } catch {
      /* ignore */
    }
  }
  return promise;
}

// Fire-and-forget cache write; quota errors and Vary:* puts must never
// surface as unhandled rejections or break the page's response.
function storeResponse(event, cache, request, response, isNewEntry, cap) {
  if (cap) return putWithCap(event, cache, request, response, isNewEntry, cap);
  const task = Promise.resolve()
    .then(() => cache.put(request, response.clone()))
    .catch(() => undefined);
  return extendLifetime(event, task);
}

// Count-capped put. The entry count is enumerated from cache.keys() once
// per SW lifetime, then tracked in memory; keys() is only re-run when the
// cap is exceeded, so the steady-state cost is O(1) per put. Pruning is
// FIFO by insertion order (cache.keys() order), not true LRU: refreshing a
// position on hit would need delete+re-put of the body on every hit.
function putWithCap(event, cache, request, response, isNewEntry, cap) {
  const task = (async () => {
    await cache.put(request, response.clone());
    if (!isNewEntry) return;
    if (cap.count === null) {
      cap.count = (await cache.keys()).length;
    } else {
      cap.count += 1;
    }
    if (cap.count > cap.max) {
      const keys = await cache.keys();
      const excess = keys.length - cap.pruneTo;
      for (const key of keys.slice(0, Math.max(0, excess))) {
        await cache.delete(key).catch(() => undefined);
      }
      cap.count = cap.pruneTo;
    }
  })().catch(() => undefined);
  return extendLifetime(event, task);
}

// Warm the hashed entry JS/CSS referenced by index.html. The page's first
// load bypasses the SW (it registers on window load), so without this the
// first repeat visit would still fetch the entry assets before caching.
async function warmHashedAssets(cache, htmlText) {
  const urls = new Set();
  const re = /["']((?:\.\/)?assets\/[^"'<> ]+)["']/g;
  let match;
  while ((match = re.exec(htmlText)) !== null) {
    const raw = match[1].startsWith('./') ? match[1] : `./${match[1]}`;
    let pathname = raw;
    try {
      pathname = new URL(raw, self.location.href).pathname;
    } catch {
      /* keep raw path for the classifier */
    }
    if (isVmAssetPath(pathname)) continue;
    urls.add(raw);
  }
  await Promise.all(
    [...urls].map(async (url) => {
      try {
        if (!(await cache.match(url))) await cache.add(url);
      } catch {
        /* offline or missing asset: runtime cache-first will retry */
      }
    }),
  );
}

async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  // Individual adds: one 404 must not sink the whole shell (addAll is atomic).
  await Promise.all(SHELL.map((url) => cache.add(url).catch(() => undefined)));
  try {
    const html = await cache.match('./index.html');
    if (html) await warmHashedAssets(cache, await html.text());
  } catch {
    /* entry warming is best-effort */
  }
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  if (self.location.hostname === 'localhost' || self.location.hostname === '127.0.0.1') {
    return;
  }
  event.waitUntil(precacheShell().catch(() => undefined));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          // Preserve the guest-bundle cache (unkernel-server.ts): it is
          // stale-while-revalidated by its owner, so keeping it across SW
          // updates only saves a 395 KB refetch per VM boot.
          .filter((key) => !CURRENT_CACHES.includes(key) && !key.startsWith('nuvio-web-guest-bundle-'))
          .map((key) => caches.delete(key).catch(() => undefined)),
      );
      // Start navigations before this SW wakes; the fetch handler consumes
      // event.preloadResponse. Feature-detected: unsupported in old Safari.
      if ('navigationPreload' in self.registration) {
        try {
          await self.registration.navigationPreload.enable();
        } catch {
          /* ignore */
        }
      }
      await self.clients.claim();
    })(),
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

function relayQueuingStrategy() {
  try {
    if (typeof ByteLengthQueuingStrategy !== 'undefined') {
      return new ByteLengthQueuingStrategy({ highWaterMark: RELAY_HWM_BYTES });
    }
  } catch {
    /* fall through */
  }
  try {
    if (typeof CountQueuingStrategy !== 'undefined') {
      return new CountQueuingStrategy({ highWaterMark: RELAY_WINDOW });
    }
  } catch {
    /* fall through */
  }
  return undefined;
}

function relayUnkernel(event, port, path) {
  const req = event.request;
  return new Promise(async (resolve) => {
    let settled = false;
    let owner = null;
    let ctrl = null;
    let timer = null;
    // Credit window: 'more' credits sent minus chunks received. pull()
    // issues credits up to RELAY_WINDOW outstanding and returns at once
    // (no pending wake promise to lose or overwrite); every received chunk
    // replenishes one credit, ack-clocked, while the stream still wants
    // data (desiredSize). Total buffered data is therefore bounded by
    // roughly RELAY_WINDOW chunks / RELAY_HWM_BYTES regardless of how
    // large the page's coalesced chunks are.
    let credits = 0;
    let streamDone = false;
    let cancelSent = false;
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

    const sendCancel = () => {
      if (cancelSent || !owner) return;
      cancelSent = true;
      try {
        owner.postMessage({ t: 'cancel' });
      } catch {
        /* ignore */
      }
    };

    const topUpCredits = () => {
      if (streamDone || !owner || !ctrl) return;
      const desired = ctrl.desiredSize;
      if (desired !== null && desired <= 0) return;
      while (!streamDone && credits < RELAY_WINDOW) {
        try {
          owner.postMessage({ t: 'more' });
        } catch {
          streamDone = true;
          return;
        }
        credits += 1;
      }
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
      streamDone = true;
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
            streamDone = true;
            sendCancel();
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
            stream = new ReadableStream(
              {
                start(c) {
                  ctrl = c;
                },
                pull() {
                  topUpCredits();
                },
                cancel() {
                  streamDone = true;
                  sendCancel();
                  ctrl = null;
                  cleanup();
                },
              },
              relayQueuingStrategy(),
            );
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
            streamDone = true;
            sendCancel();
            cleanup();
          } else {
            // Prefetch the first window while the media pipeline spins up.
            topUpCredits();
          }
        } else if (d.t === 'chunk') {
          if (streamDone || !ctrl) return;
          if (credits > 0) credits -= 1;
          try {
            ctrl.enqueue(new Uint8Array(d.data));
          } catch {
            streamDone = true;
            ctrl = null;
            sendCancel();
            cleanup();
            return;
          }
          topUpCredits();
        } else if (d.t === 'end') {
          streamDone = true;
          credits = 0;
          if (ctrl) {
            try {
              ctrl.close();
            } catch {
              /* ignore */
            }
            ctrl = null;
          }
          cleanup();
        } else if (d.t === 'error') {
          streamDone = true;
          credits = 0;
          if (ctrl) {
            try {
              ctrl.error(new Error(d.message || 'Unkernel stream error'));
            } catch {
              /* ignore */
            }
            ctrl = null;
          } else {
            finish(new Response(d.message || 'Unkernel relay failed.', { status: d.status || 502 }));
          }
          cleanup();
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

function respondCacheFirst(event, cacheName, request, cap) {
  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (isCacheableResponse(response, false)) {
        storeResponse(event, cache, request, response, true, cap);
      }
      return response;
    })(),
  );
}

function respondStaleWhileRevalidate(event, cacheName, request, cap, allowOpaque) {
  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName);
      const cached = await cache.match(request);
      const network = fetch(request)
        .then((response) => {
          if (isCacheableResponse(response, allowOpaque)) {
            storeResponse(event, cache, request, response, !cached, cap);
          }
          return response;
        })
        .catch((err) => {
          if (cached) return cached;
          throw err;
        });
      return cached || network;
    })(),
  );
}

function cacheShellNavigation(event, response) {
  const task = (async () => {
    const cache = await caches.open(SHELL_CACHE);
    storeResponse(event, cache, './index.html', response, false, null);
    const htmlText = await response.clone().text();
    await warmHashedAssets(cache, htmlText);
  })().catch(() => undefined);
  extendLifetime(event, task);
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

  // Credentialed requests are never cached (addon APIs included).
  if (request.headers.has('authorization')) return;

  // Streams and media: always network, never cached.
  if (isStreamRequest(url) || request.headers.has('Range')) return;

  // Raw VM files (alpine.erofs, guest server bundle): mutable URLs fetched
  // with Range semantics by the VM engine. Network + HTTP cache only.
  if (url.origin === self.location.origin && /(?:^|\/)unkernel\//.test(url.pathname)) return;

  // Navigations: preload (where supported) -> network-first, then cached
  // shell. Network-first is required so a deploy's new index.html (and its
  // new hashed assets) is discovered instead of serving a stale shell
  // forever; preload hides the SW-startup latency of that round trip.
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const preload = event.preloadResponse;
        if (preload) {
          try {
            const response = await preload;
            if (response) {
              if (isCacheableResponse(response, false)) {
                cacheShellNavigation(event, response);
              }
              return response;
            }
          } catch {
            /* preload failed (e.g. offline): fall through to cache */
          }
        }
        try {
          const response = await fetch(request);
          if (isCacheableResponse(response, false)) {
            cacheShellNavigation(event, response);
          }
          return response;
        } catch {
          const cache = await caches.open(SHELL_CACHE);
          const cached = await cache.match('./index.html');
          return cached || Response.error();
        }
      })(),
    );
    return;
  }

  // Images (posters/backdrops): stale-while-revalidate in a capped cache.
  if (request.destination === 'image') {
    respondStaleWhileRevalidate(event, IMAGE_CACHE, request, imageCap, true);
    return;
  }

  if (url.origin !== self.location.origin) return;

  // VM payload (hashed .wasm, vk-shader/virgl/unkernel chunks): cache-first
  // in its own capped cache. It is only ever downloaded by JSPI-capable
  // Chrome desktop clients (never iPhone Safari, which lacks JSPI), so the
  // quota cost lands where headroom is largest, and keeping it out of the
  // shell/image caches means a VM-cache eviction cannot take posters or
  // the app shell with it. Repeat VM boots skip a ~16 MB re-download.
  if (isVmAssetPath(url.pathname)) {
    respondCacheFirst(event, VM_CACHE, request, vmCap);
    return;
  }

  // Hashed entry assets (immutable content-addressed names): cache-first
  // is correct - a new build is a new URL, so entries can never go stale.
  // Stale-while-revalidate would only add a pointless revalidation fetch.
  if (url.pathname.includes('/assets/')) {
    respondCacheFirst(event, SHELL_CACHE, request, null);
    return;
  }

  // Other same-origin statics have mutable URLs (manifest, icons, favicon):
  // serve cached instantly, revalidate in the background.
  respondStaleWhileRevalidate(event, SHELL_CACHE, request, null, false);
});
