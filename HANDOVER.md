# Nuvio Web — AI Agent Handover

> **Repo**: `/home/luis/dev/nuvio-web` (`https://github.com/luis-ota/nuvio-web`, branch `main`)  
> **Live URL**: `https://luis-ota.github.io/nuvio-web/`  
> **Latest Deployed Commit**: `0c8ec65` (GitHub Pages CI green)  
> **Stack**: Vite 6, React 19, TypeScript 5.7, Tailwind CSS v4, `lucide-react`, `hls.js`, `unkernel` (lazy-loaded WASM Linux VM), `torrent-stream` (pre-bundled guest server)

---

## 1. Non-Negotiable Project Rules
- **Package manager / runtime**: Always use `bun` (`bun install`, `bun add`, `bun run typecheck`, `bun run build`, `bunx`). Never use `npm`, `node`, `npx`, `pnpm`, or `yarn`.
- **Language**: 100% English in all code, identifiers, UI strings, comments, commits, and technical docs.
- **Zero emojis / Unicode icon glyphs**: All UI icons must come from `lucide-react` (or clean SVGs). Never use raw Unicode glyphs (`▶`, `★`, `‹`, `›`, `×`, `✓`, `🔇`, `🔊`, `👤`, etc.).
- **Zero secrets in repo**: Never commit credentials, tokens, or user emails/passwords.
- **Responsive target**: Mobile-first (**iPhone / iOS Safari PWA**, `390×844` with `viewport-fit=cover` and `env(safe-area-inset-*)`), while remaining fully polished and usable on **desktop browsers** (`1280×800+`).
- **Infra**: Before touching any Coolify / Oracle / Cloudflare / production infra, read `~/.agents/INFRA.md` and `~/.agents/RUNBOOK-DEPLOY-PROD.md` (R$ 0 infrastructure constraint; require explicit user approval).

---

## 2. Chronological Summary of Work Completed

All work below is committed on `origin/main` and deployed live to GitHub Pages:

1. **`bf1b6c1` — `feat: Nuvio mobile/desktop UI overhaul, working HLS playback, and faster Pages CI`**
   - Audited the broken initial port against the official Nuvio Mobile app (`tapframe/NuvioStreaming`) across 9 baseline iPhone screenshots and 15 post-fix screenshots (10 mobile `390×844` + 5 desktop `1280×800`).
   - Replaced all emojis and Unicode icon glyphs with `lucide-react`.
   - Unified the Nuvio dark design system (`#0d0d0d` canvas, `#1a1a1a` / `#242424` surfaces, `.nuvio-glass` blur utility, removed Netflix red and mismatched black bands).
   - Added [src/lib/theme-store.ts](file:///home/luis/dev/nuvio-web/src/lib/theme-store.ts) with 6 Nuvio accent swatches (`white`, `arctic`, `violet`, `gold`, `jade`, `rose`) + AMOLED pure-black mode (`#000000`) persisted in `localStorage`.
   - Built the official Nuvio mobile **floating frosted-glass bottom pill tab bar** (hidden on Detail & Player, proper `env(safe-area-inset-bottom)` clearance) and desktop persistent left sidebar in [src/App.tsx](file:///home/luis/dev/nuvio-web/src/App.tsx).
   - Added 16:9 Continue Watching cards ([src/components/LandscapeCard.tsx](file:///home/luis/dev/nuvio-web/src/components/LandscapeCard.tsx)) and fluid `layout="rail" | "grid"` poster cards ([src/components/PosterCard.tsx](file:///home/luis/dev/nuvio-web/src/components/PosterCard.tsx)) fixing mobile 3-column grids (`grid-cols-3`).
   - Replaced dead `403` Google sample MP4 URLs in [src/data/demo-catalog.json](file:///home/luis/dev/nuvio-web/src/data/demo-catalog.json) with verified live CORS `*` HTTP `200` HLS/MP4 streams (`test-streams.mux.dev`, `demo.unified-streaming.com`, `devstreaming-cdn.apple.com`, `interactive-examples.mdn.mozilla.net`).
   - Overhauled all 7 screens (`Home`, `Discover` with genre chips, `Search` with debounced input & removable recents, `Library` with segmented tabs, `Detail` with episode auto-resume & horizontal season selector, `Player` with touch double-tap ±10s & dismissible Subtitles/Quality & Audio/Sources sheets, `Settings` with grouped cards) and fixed listener leaks on `signOut()` in [src/lib/nuvio-sync.ts](file:///home/luis/dev/nuvio-web/src/lib/nuvio-sync.ts).

2. **`c985e1d` — `fix: real-addon resource filtering, torrent streaming server & magnet UX, iOS player hardening, and mobile overflow`**
   - Diagnosed real-account playback failure: synced addons (`Nuvio Catalog Addon`, `OpenSubtitles v3`, `Torrentio` without Debrid) returned ~270 P2P `infoHash` torrents and 0 direct HTTP streams, while querying non-stream addons caused `404` console errors.
   - Added `addonSupportsResource()` in [src/lib/addon-client.ts](file:///home/luis/dev/nuvio-web/src/lib/addon-client.ts) and filtered `aggregateStreams()`, `aggregateSubtitles()`, and `loadMeta()` — eliminating all `404`s.
   - Added Streaming Server support (`getStreamingServerUrl` / `setStreamingServerUrl` / `resolveTorrentStreamUrl`) and `buildMagnetUrl()` + clean Torrentio metadata parsing (`cleanTitle`, `fileSize`, `seeders` with zero raw emojis) in [src/lib/streams.ts](file:///home/luis/dev/nuvio-web/src/lib/streams.ts).
   - Upgraded [src/screens/DetailScreen.tsx](file:///home/luis/dev/nuvio-web/src/screens/DetailScreen.tsx): Play CTA never silently dead (scrolls to `#streams-heading` when only P2P torrents exist), single P2P banner (instead of 270 repeated warnings), quality filter chips (`All`, `Playable`, `4K`, `1080p`, `720p`), 25-item pagination, interactive `Open magnet` / `Copy magnet` pills, and zero horizontal overflow on unspaced release filenames.
   - Hardened iOS Safari playback in [src/lib/player.ts](file:///home/luis/dev/nuvio-web/src/lib/player.ts), [src/screens/PlayerScreen.tsx](file:///home/luis/dev/nuvio-web/src/screens/PlayerScreen.tsx), and [src/lib/nav.ts](file:///home/luis/dev/nuvio-web/src/lib/nav.ts): `video.load()`, `preload="auto"`, unblocked center Play button, `sessionStorage`-mirrored `pendingPlay`, and 1-tap External Player handoff (`Outplayer`, `Infuse`, `VLC`).
   - Fixed `"Connected as <long-email>"` horizontal overflow on 390px mobile in [src/screens/SettingsScreen.tsx](file:///home/luis/dev/nuvio-web/src/screens/SettingsScreen.tsx).
   - Bumped Service Worker cache and added `self.skipWaiting()` in [public/sw.js](file:///home/luis/dev/nuvio-web/public/sw.js) + `reg.update()` in [src/main.tsx](file:///home/luis/dev/nuvio-web/src/main.tsx).

3. **`579f67a` — `fix(ci): split build and deploy jobs so deploy-pages finds github-pages artifact`**
   - Optimized [.github/workflows/pages.yml](file:///home/luis/dev/nuvio-web/.github/workflows/pages.yml): pinned `bun-version: "1.4.4"`, cached `~/.bun/install/cache` (by `bun.lock`) and `node_modules/.tmp` (`.tsbuildinfo` restored *after* `bun install --frozen-lockfile --no-progress`), ran `bun run typecheck` and `bunx vite build` in parallel, shallow checkout (`fetch-depth: 1`, `persist-credentials: false`), and kept `build` and `deploy` as separate jobs as required by `actions/deploy-pages@v4` (~22–26s build + ~10–11s deploy).

4. **`83a0d02` — `feat: 3-slot streaming server fallback, automatic player failover, multi-proxy DNS resilience, and ElfHosted presets`**
   - Added primary + 3-slot ordered Fallback Streaming Server pool (`getStreamingServerFallbacks`, `setStreamingServerFallbacks`, `getOrderedStreamingServers`, `resolveTorrentFallbackUrls`, `probeStreamingServer`) in [src/lib/addon-client.ts](file:///home/luis/dev/nuvio-web/src/lib/addon-client.ts).
   - Added automatic monotonic failover across `fallbackUrls` in [src/screens/PlayerScreen.tsx](file:///home/luis/dev/nuvio-web/src/screens/PlayerScreen.tsx) (`Trying backup server (X/Y)...`).
   - Added multi-proxy DNS/CORS fallback in `fetchJson()` (direct -> up to 3 newline/comma-separated proxy templates) with Brazil DNS / Torrentio actionable error hints.
   - Added live-verified `200 OK` CORS `*` addon quick presets in Settings: **MediaFusion (ElfHosted)**, **Comet (ElfHosted)**, and **Jackettio (ElfHosted)** alongside **Cinemeta**.

5. **`7534f0d` — `feat: add in-browser Unkernel Linux VM torrent streaming server for Chrome 137+`**
   - Integrated [`pithings/unkernel`](https://github.com/pithings/unkernel) (`unkernel@0.3.0-261208-e33fa0c`) in single-CPU WebAssembly JSPI mode (no `COOP`/`COEP` required; strictly lazy dynamic `import('unkernel/web')` so non-JSPI browsers like iPhone Safari download 0 bytes and stay unbroken).
   - Hosted official Alpine EROFS rootfs at [public/unkernel/alpine.erofs](file:///home/luis/dev/nuvio-web/public/unkernel/alpine.erofs) (`3.9 MB`, fetched lazily via `Range` requests).
   - Created [scripts/guest-stream-server.mjs](file:///home/luis/dev/nuvio-web/scripts/guest-stream-server.mjs) and pre-bundled it with `bun run build:guest` into [public/unkernel/nuvio-stream-server.cjs](file:///home/luis/dev/nuvio-web/public/unkernel/nuvio-stream-server.cjs) (`395 KB`, `torrent-stream` embedded) — cutting VM cold boot from 4+ minutes (`npm install` in WASM) down to **~37 seconds** (`apk add --no-cache nodejs` only).
   - Implemented [src/lib/unkernel-server.ts](file:///home/luis/dev/nuvio-web/src/lib/unkernel-server.ts) (runs guest commands as `{ user: 'root' }`, streams the pre-bundled `.cjs` via `proc.stdin` into `/tmp/nuvio-server/`, spawns Node on `0.0.0.0:11470`, awaits `NUVIO_STREAM_SERVER_READY`, probes `./__unkernel__/11470/settings`, and registers the runtime server via `setRuntimeStreamingServer()`).
   - Upgraded [public/sw.js](file:///home/luis/dev/nuvio-web/public/sw.js) (`nuvio-web-v3`) to relay `/__unkernel__/<port>/<path>` via `MessageChannel` -> `vm.fetch()` with full HTTP `206 Partial Content` / `Content-Range` streaming chunks for `<video>` seeking (and bypassed static caching on `localhost`/`127.0.0.1` for Vite HMR).
   - Added **In-Browser Streaming Server (Unkernel · Chrome)** card in Settings (Start/Stop VM, Wisp URL, Test VM endpoint, auto-scrolling live boot logs) and 1-tap `Start In-Browser VM` button in Detail's P2P banner.

6. **`0c8ec65` — `fix: default Unkernel VM to public Wisp fallback pool for GitHub Pages`**
   - Live-probed public Wisp servers with `Origin: https://luis-ota.github.io`: `wss://wisp.unkernel.dev:6680/` returned `404` on non-localhost origins, while `wss://anura.pro/`, `wss://anura.pro/wisp/`, and `wss://wisp.mercurywork.shop/` returned `HTTP/1.1 101 Switching Protocols`.
   - Updated `DEFAULT_WISP_URL = 'wss://anura.pro/'` and `getWispServerList()` in [src/lib/unkernel-server.ts](file:///home/luis/dev/nuvio-web/src/lib/unkernel-server.ts) to pass the full fallback pool to `unkernel.wispBackend(...)` (automatically migrating non-localhost users off the old `wisp.unkernel.dev:6680` default).
   - Added 1-tap Wisp preset pills (`Anura`, `Mercury`, `Unkernel (localhost)`) in [src/screens/SettingsScreen.tsx](file:///home/luis/dev/nuvio-web/src/screens/SettingsScreen.tsx).

---

## 3. Architecture & Key Files

| Area | Files | Notes |
|---|---|---|
| Shell & Routing | [src/App.tsx](file:///home/luis/dev/nuvio-web/src/App.tsx), [src/lib/nav.ts](file:///home/luis/dev/nuvio-web/src/lib/nav.ts), [src/main.tsx](file:///home/luis/dev/nuvio-web/src/main.tsx), [index.html](file:///home/luis/dev/nuvio-web/index.html) | Hash routing (`#/...`), floating glass mobile pill bar, desktop left rail, `sessionStorage` playback resilience |
| Theme & Styling | [src/index.css](file:///home/luis/dev/nuvio-web/src/index.css), [src/lib/theme-store.ts](file:///home/luis/dev/nuvio-web/src/lib/theme-store.ts) | CSS custom properties, 6 Nuvio accent themes, AMOLED toggle, `.nuvio-glass`, `.pt-safe`, `.pb-nav-safe`, `.nuvio-range` |
| UI Components | [src/components/HeroSpotlight.tsx](file:///home/luis/dev/nuvio-web/src/components/HeroSpotlight.tsx), [src/components/CatalogRail.tsx](file:///home/luis/dev/nuvio-web/src/components/CatalogRail.tsx), [src/components/PosterCard.tsx](file:///home/luis/dev/nuvio-web/src/components/PosterCard.tsx), [src/components/LandscapeCard.tsx](file:///home/luis/dev/nuvio-web/src/components/LandscapeCard.tsx) | Full-bleed hero, horizontal rails, fluid grid/rail poster cards, 16:9 Continue Watching cards |
| Screens | [HomeScreen.tsx](file:///home/luis/dev/nuvio-web/src/screens/HomeScreen.tsx), [DiscoverScreen.tsx](file:///home/luis/dev/nuvio-web/src/screens/DiscoverScreen.tsx), [SearchScreen.tsx](file:///home/luis/dev/nuvio-web/src/screens/SearchScreen.tsx), [LibraryScreen.tsx](file:///home/luis/dev/nuvio-web/src/screens/LibraryScreen.tsx), [DetailScreen.tsx](file:///home/luis/dev/nuvio-web/src/screens/DetailScreen.tsx), [PlayerScreen.tsx](file:///home/luis/dev/nuvio-web/src/screens/PlayerScreen.tsx), [SettingsScreen.tsx](file:///home/luis/dev/nuvio-web/src/screens/SettingsScreen.tsx) | All 7 Nuvio screens verified on mobile `390×844` and desktop `1280×800` |
| Addons, Streams & Player | [src/lib/addon-client.ts](file:///home/luis/dev/nuvio-web/src/lib/addon-client.ts), [src/lib/streams.ts](file:///home/luis/dev/nuvio-web/src/lib/streams.ts), [src/lib/player.ts](file:///home/luis/dev/nuvio-web/src/lib/player.ts), [src/lib/nuvio-sync.ts](file:///home/luis/dev/nuvio-web/src/lib/nuvio-sync.ts), [src/lib/demo.ts](file:///home/luis/dev/nuvio-web/src/lib/demo.ts), [src/data/demo-catalog.json](file:///home/luis/dev/nuvio-web/src/data/demo-catalog.json) | Resource filtering, 3-slot Streaming Server pool, multi-proxy DNS fallback, HLS/native playback + external player schemes |
| In-Browser VM (Chrome 137+) | [src/lib/unkernel-server.ts](file:///home/luis/dev/nuvio-web/src/lib/unkernel-server.ts), [scripts/guest-stream-server.mjs](file:///home/luis/dev/nuvio-web/scripts/guest-stream-server.mjs), [public/unkernel/nuvio-stream-server.cjs](file:///home/luis/dev/nuvio-web/public/unkernel/nuvio-stream-server.cjs), [public/unkernel/alpine.erofs](file:///home/luis/dev/nuvio-web/public/unkernel/alpine.erofs), [public/sw.js](file:///home/luis/dev/nuvio-web/public/sw.js), [vite.config.ts](file:///home/luis/dev/nuvio-web/vite.config.ts) | Lazy `unkernel` WASM VM, pre-bundled `torrent-stream` HTTP `206` guest server, SW `MessageChannel` relay, public Wisp fallback pool |
| CI/CD | [.github/workflows/pages.yml](file:///home/luis/dev/nuvio-web/.github/workflows/pages.yml), [package.json](file:///home/luis/dev/nuvio-web/package.json) | Cached Bun + incremental TS cache + parallel typecheck/build + 2-job GitHub Pages deploy |

---

## 4. Verified Technical Constraints (Do Not Re-Discover)
1. **No public open Stremio streaming servers exist**: Stremio's `stremio-server` is local-first (`127.0.0.1:11470` / `local.strem.io:12470`) or private self-hosted. Never hardcode fake/dead public streaming server URLs.
2. **Browser `fetch()` cannot override OS DNS**: To bypass Brazil ISP/Google DNS blocks on `torrentio.strem.fun`, users need either (a) a working HTTPS proxy in Settings → `CORS / DNS Proxy`, (b) device Private DNS / DoH (`1.1.1.1`), or (c) non-blocked ElfHosted addons (`MediaFusion`, `Comet`, `Jackettio`). Public CORS proxies (`codetabs`, `corsproxy.io`, `allorigins`) failed live (`521`/`403`/timeout).
3. **`pithings/unkernel` browser limits**:
   - Single-CPU mode works on GitHub Pages **without `COOP`/`COEP`**, but requires **WebAssembly JSPI** (Chrome/Edge 137+). Current iPhone Safari does **not** support JSPI, so the feature must stay strictly lazy-loaded and feature-detected.
   - `vm.exec()` / `vm.spawn()` on `alpine.erofs` default to `user` (uid 1000) — always pass `{ user: 'root' }` for `apk` and `/tmp/nuvio-server` setup.
   - `wss://wisp.unkernel.dev:6680/` rejects non-`localhost` / non-`unkernel.dev` origins (`404`); public Wisp fallback (`wss://anura.pro/`, `wss://anura.pro/wisp/`, `wss://wisp.mercurywork.shop/`) is required on GitHub Pages.
   - If modifying `scripts/guest-stream-server.mjs`, always re-run `bun run build:guest` so `public/unkernel/nuvio-stream-server.cjs` stays in sync.
4. **GitHub Pages CI**: `actions/upload-pages-artifact@v3` and `actions/deploy-pages@v4` must remain in separate jobs (`build` and `deploy`); merging them into one job fails with `No artifacts named "github-pages" were found`.

---

## 5. Verification Status
- **Build & Types**: `bun run typecheck && bun run build` exits `0` (`unkernel` cleanly code-split into lazy async chunks).
- **Live QA (12 rounds)**: Verified on both mobile (`390×844`) and desktop (`1280×800`) with `0` console errors, `0` page errors, `0` failed network requests, `0` broken images, `0` horizontal overflow, and `0` emojis/Unicode glyphs.
- **Unkernel VM Live Test (Round 12)**: Verified on non-`localhost` origin (`http://127.0.0.1:5173/`) via public Wisp `wss://anura.pro/` — booted in **~37s**, reached `Running (127.0.0.1:11470 in VM)`, returned `200 OK (116 ms)` with `{"ok":true,"engine":"unkernel-torrent-stream","torrentReady":true}`, and flipped 270 real synced Torrentio streams to playable.
- **CI Deploy**: Latest run `#48151893428` succeeded (`build` 26s, `deploy` 11s).

---

## 6. Recommended Next Steps (Require User Approval Before Infra Changes)
1. **R$ 0 Cloudflare Worker Addon Proxy**: Deploy a tiny Cloudflare Worker on Cloudflare's `1.1.1.1` edge to automatically unblock `torrentio.strem.fun` for Brazil users, and wire it as the default fallback proxy in Settings.
2. **R$ 0 Private Wisp Server or Native `stremio/server` on Coolify (`*.wired.rs`)**:
   - A private Wisp server removes public Wisp rate/bandwidth limits for Chrome Unkernel streaming.
   - A native `stremio/server` container behind Cloudflare HTTPS unlocks **direct iPhone Safari P2P torrent playback** (where Unkernel JSPI is unavailable).
3. **End-to-End Video Frame Test via Unkernel**: Test playing a real MP4/WebM torrent through `/__unkernel__/11470/:infoHash/:fileIdx` on live GitHub Pages (`https://luis-ota.github.io/nuvio-web/`) and handle MKV/non-browser codecs cleanly (e.g., guiding to Outplayer/Infuse/VLC or transcoding when a native server is configured).
