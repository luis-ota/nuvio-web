/* Nuvio Web service worker.
   Rules (from specs/10 + 29): never cache streams, media segments,
   Range requests, or credentialed requests. Cache the app shell and
   poster images only. */
const CACHE = 'nuvio-web-v2';
const SHELL = ['./', './index.html', './manifest.webmanifest'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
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

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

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
  // Cross-origin addon API calls: let the network handle them (no SW cache).
});
