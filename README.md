# Nuvio Web

An iPhone-first, installable web version of the [Nuvio](https://nuvio.tv/)
media client — the same "bring your own addons" model as Stremio, in the
browser. No App Store needed: install it to your iPhone Home Screen and it
opens full-screen like a native app (PWA).

Nuvio Web holds **no content of its own**. Catalogs, details, streams, and
subtitles come from the Stremio-compatible addons you install — paste any
addon's `manifest.json` link, exactly like in Stremio or the Nuvio apps.
With zero addons it ships a clearly labeled demo catalog with public sample
videos so every screen works out of the box.

**Live:** https://luis-ota.github.io/nuvio-web/ — open it in Safari on your
iPhone and Add to Home Screen.

## Run it

Requires [Bun](https://bun.sh) (this project never uses npm/node/pnpm).

```bash
bun install
bun run dev        # dev server on http://localhost:5173
bun run build      # typecheck + production build to dist/
bun run preview    # serve the production build (with service worker)
```

To test on a real iPhone on the same Wi-Fi: `bun run preview` binds to your
LAN address, but note iOS only allows Home Screen installs and service
workers on **secure contexts** (HTTPS, or localhost on the dev machine).
For a phone test, deploy `dist/` to any static HTTPS host, or use a tunnel.

## Install on iPhone (no App Store)

1. Open the deployed page in **Safari**.
2. Tap **Share → Add to Home Screen**.
3. Tap **Add** — Nuvio launches full-screen from your Home Screen.

Installing matters beyond looks: Safari may clear site data for web apps
that sit unused in a tab, which would erase your locally saved library and
watch progress. The installed (standalone) mode keeps it.

## Addons

Settings → Addons: paste a `manifest.json` install URL. A public starting
point is built in as a one-tap preset (Cinemeta — catalogs/details only).
Stream addons (debrid-backed or direct-link) work the same way.

Honest limitations, by design:

- **Torrents can't play in a browser.** Streams that come back as direct
  HTTP/HLS links play instantly here (this is how debrid-backed addons
  return streams). Raw torrent (`infoHash`) streams are shown but marked,
  with an explanation, instead of failing silently.
- **Some addons block browser requests (CORS).** If installs fail with a
  reachability error, Settings → Advanced lets you route requests through a
  CORS proxy you trust. Direct is the default; only use a proxy you trust,
  because it can see the URLs it forwards.
- **Some stream formats can't play on iPhone Safari** (e.g. MKV/AC3/Dolby
  Vision files). The player falls back gracefully and tells you to pick
  another source.
- **Sync connects to the official Nuvio account.** Sign in with the same
  account as the official app and addons, My List, watch progress, and
  history sync both ways (Settings → Official Nuvio app). A self-hosted
  sync server can be configured there too. The demo catalog is never synced.

## What's inside

- **Home** — hero spotlight, Continue Watching, catalog rails from every
  addon (one broken addon never blocks the board; 8s timeout each).
- **Discover** — every addon catalog (+ demo), paginated grid.
- **Search** — debounced search across addons and the demo catalog, with
  recents and type filters.
- **Detail** — rich meta, seasons/episodes with stills and progress,
  My List, streams list with quality badges (4K/HDR/DV/cached/seeders).
- **Player** — iPhone-first controls: tap to play/pause, double-tap ±10s,
  scrubber, fullscreen (video-element on iOS), PiP and AirPlay where
  Safari offers them, subtitle picker (addon tracks converted to WebVTT),
  playback speed, resume saving every 5s, next-episode autoplay prompt,
  keyboard shortcuts on desktop.
- **Library** — Continue Watching, My List, History, export/import/clear.
- **Settings** — official-app account sync, addon manager
  (install/enable/remove, masked URLs so credential-bearing links aren't
  displayed), CORS proxy, iPhone install help, library backup.

## Stack

Vite + React 19 + TypeScript + Tailwind CSS v4, Bun only. Runtime
dependencies: React, ReactDOM, and `hls.js` — loaded lazily, and only on
non-Safari browsers (iPhone Safari plays HLS natively). No router or state
libraries; a tiny hash router and `useSyncExternalStore` stores keep the
initial bundle small (< 300 KB gzip). The service worker is hand-written:
app shell + posters are cached, streams/media are never cached.

The PWA uses dark `#0B0B0F` with a single flat lime accent — an original
design in the spirit of Nuvio, not a copy of its assets.

## Development notes

- All code and UI copy are in English.
- `src/lib/addon-client.ts` is the Stremio addon protocol client
  (manifest/catalog/meta/stream/subtitles) with timeouts and an optional
  user-configured CORS proxy.
- `src/data/demo-catalog.json` is the zero-addon demo dataset: demo IDs,
  placeholder art, and public sample streams only (Google sample bucket +
  Apple HLS samples). See `../specs/15-demo-catalog.md`.
- This app was built by a 30-agent swarm. The research, specs, and
  prototypes are in `../research`, `../specs`, and `../prototypes`.
