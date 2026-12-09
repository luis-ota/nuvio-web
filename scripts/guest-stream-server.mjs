import http from 'node:http';
import torrentStream from 'torrent-stream';

const PORT = 11470;
const engines = new Map();

// Single-CPU WASM tuning. The guest shares one emulated core between the
// torrent engine (per-piece SHA-1, swarm bookkeeping, disk writes) and the
// HTTP server below, so every concurrent wire is event-loop work taken
// directly from time-to-first-byte.
const ENGINE_CONNECTIONS = 20; // Was 40. Each wire adds block-request
// bookkeeping, speedometers, bitfield/have broadcasts and rechoke sorting.
// Reliable seeders for popular Torrentio hashes are plentiful, and a video
// needs only a handful of healthy unchoked peers; 40 wires mostly churned
// on unreachable NAT peers while starving first-piece assembly.
const ENGINE_UPLOAD_SLOTS = 3; // Was the torrent-stream default of 10.
// Serving uploaded blocks costs store reads and socket writes on the same
// CPU, but zero slots invites peers to choke us (tit-for-tat), so keep a
// minimal number of rechoke slots for reciprocity.
const METADATA_TIMEOUT_MS = 30000; // Was 45000. Fail fast, evict the dead
// engine (see getEngine), and let the client's retry re-announce instead of
// holding the request open past typical player timeouts.
const LOOKAHEAD_BYTES = 8 * 1024 * 1024; // Low-priority prefetch window past
// the requested range end, dropped on stream close.

// The parent harness hands us only an infoHash, so the magnet built in
// getEngine carries no tr= trackers and torrent-stream would otherwise
// announce to nobody: peer discovery then depends entirely on DHT. DHT and
// udp:// trackers ride UDP, which the public Wisp servers used by unkernel
// do not carry (see unkernel's known limits), so that bootstrap can never
// complete in-page. wss:// trackers are also useless here: the bundled
// bittorrent-tracker client only builds WebSocket trackers when a browser
// window or wrtc implementation exists, neither of which is present in the
// guest Node runtime. Plain HTTP(S) trackers traverse Wisp as ordinary TCP,
// so announce to a small set of long-lived HTTP trackers instead.
const TRACKERS = [
  'https://tracker.opentrackr.org/announce',
  'http://tracker.openbittorrent.com:80/announce',
  'https://tracker.torrent.eu.org:443/announce',
  'http://exodus.desync.com:6969/announce',
];

function mimeFor(name = '') {
  const lower = name.toLowerCase();
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.avi')) return 'video/x-msvideo';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  return 'application/octet-stream';
}

function getEngine(infoHash, extraTrackers) {
  let entry = engines.get(infoHash);
  if (entry) return entry;
  const magnet = `magnet:?xt=urn:btih:${encodeURIComponent(infoHash)}`;
  // Per-stream HTTP(S) trackers forwarded by the host (?tr=...) merge ahead
  // of the static defaults: they are the trackers this torrent actually
  // announced on, which rescues hashes the static list has no peers for.
  const trackers = [...new Set([...(extraTrackers || []), ...TRACKERS])].slice(0, 10);
  const engine = torrentStream(magnet, {
    path: '/tmp/nuvio-torrents',
    connections: ENGINE_CONNECTIONS,
    uploads: ENGINE_UPLOAD_SLOTS,
    trackers,
    tracker: true,
    // UDP-only discovery cannot work over the public Wisp transport (see
    // TRACKERS above), so do not burn the single CPU on DHT bootstrap
    // retries and per-engine announce timers that can never complete.
    dht: false,
    // Skip the whole-torrent re-hash torrent-stream otherwise runs before
    // emitting 'ready'. That pass SHA-1s every stored piece (zeros on a
    // fresh file) and delays response headers until it finishes, which is
    // pure first-byte latency on this CPU. It is safe to skip here: the
    // guest /tmp is recreated on every VM boot, this map keeps exactly one
    // engine per infoHash, and pieces are still SHA-1 verified at download
    // time before being stored. Pieces left on disk by a previous engine in
    // the same boot are simply re-fetched, never trusted unverified,
    // because the bitfield starts empty.
    // Note: torrent-stream 1.2.1 has no downloadLimit/uploadLimit options
    // (those exist in webtorrent), and its only rate knob, the flood/pulse
    // governor, throttles against cumulative bytes and aggregate speed in a
    // bursty sawtooth that would also punish seeks after the flood budget
    // is spent. Unlimited burst is the right choice for first-byte latency;
    // CPU pressure is instead bounded by the connection/upload caps above.
    verify: false,
  });
  entry = { engine, readyPromise: null };
  entry.readyPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Torrent metadata timed out')),
      METADATA_TIMEOUT_MS,
    );
    engine.on('ready', () => {
      clearTimeout(timer);
      resolve(engine);
    });
    engine.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  engines.set(infoHash, entry);
  // A failed metadata fetch must not poison the cache: previously the
  // rejected promise stayed in the map forever, so every retry failed
  // instantly and the orphaned engine kept consuming CPU. Evict and
  // destroy it so the next request starts a fresh announce.
  entry.readyPromise.catch(() => {
    if (engines.get(infoHash) === entry) engines.delete(infoHash);
    engine.destroy();
  });
  return entry;
}

function serveBytes(req, res, engine, file, start, end, statusCode, contentType) {
  const total = file.length;
  const headers = {
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
    'Content-Type': contentType,
  };
  if (statusCode === 206) {
    headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
  }
  res.writeHead(statusCode, headers);
  // HEAD still waits for metadata above (file size and file selection need
  // it), but once the engine is ready this is served from memory and never
  // creates a stream, so it triggers no piece downloads.
  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  // createReadStream selects exactly [start, end] at stream priority, and
  // torrent-stream's picker then scans that selection forwards from the
  // first missing piece, so pieces around the seek offset are fetched
  // sequentially first (verified in torrent-stream's select/file-stream;
  // there is no rarest-first mode to fight). The file stream also marks the
  // next ~1 MiB of pieces critical, allowing hotswap away from slow peers.
  const stream = file.createReadStream({ start, end });

  // Bounded lookahead at lower priority than the stream itself: wires only
  // work on these pieces with capacity the requested range cannot use, so
  // the bytes right after a range are usually already resident when the
  // player asks for the next range, without delaying the requested bytes.
  let lookahead = null;
  const pieceLength = engine.torrent ? engine.torrent.pieceLength : 0;
  if (pieceLength > 0 && total > 0) {
    const fileOffset = file.offset || 0;
    const from = Math.floor((fileOffset + end) / pieceLength) + 1;
    const lastPiece = Math.floor((fileOffset + total - 1) / pieceLength);
    const to = Math.min(
      lastPiece,
      Math.floor(
        (fileOffset + Math.min(total - 1, end + LOOKAHEAD_BYTES)) / pieceLength,
      ),
    );
    if (from <= to) {
      engine.select(from, to, false);
      lookahead = { from, to };
    }
  }

  let cleanedUp = false;
  const cleanupLookahead = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (lookahead) engine.deselect(lookahead.from, lookahead.to, false);
  };

  stream.on('error', () => res.destroy());
  stream.on('end', cleanupLookahead);
  stream.on('close', cleanupLookahead);
  req.on('close', () => {
    cleanupLookahead();
    stream.destroy();
  });
  // Backpressure: pipe pauses this readable whenever the response socket
  // buffer fills, and the file stream pushes at most one piece per read
  // cycle (its internal high-water mark is already below one piece, and
  // createReadStream exposes no high-water-mark option to raise it), so a
  // slow client naturally stops store reads. torrent-stream offers no
  // engine pause API; pieces already in flight (at most 5 blocks per wire)
  // simply land in the store, a bounded ~1.6 MB at the caps above.
  stream.pipe(res);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (url.pathname === '/settings' || url.pathname === '/health') {
    const body = JSON.stringify({
      ok: true,
      engine: 'unkernel-torrent-stream',
      torrentReady: true,
    });
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length >= 1 && /^[a-fA-F0-9]{32,64}$/.test(parts[0])) {
    const infoHash = parts[0];
    const requestedIdx = parts[1] !== undefined ? Number(parts[1]) : 0;
    try {
      const forwardedTrackers = url.searchParams
        .getAll('tr')
        .filter((t) => /^https?:\/\//i.test(t))
        .slice(0, 6);
      const { readyPromise } = getEngine(infoHash, forwardedTrackers);
      const engine = await readyPromise;
      const files = engine.files || [];
      if (files.length === 0) {
        res.writeHead(404);
        res.end('No files in torrent');
        return;
      }
      let file =
        Number.isInteger(requestedIdx) && files[requestedIdx]
          ? files[requestedIdx]
          : null;
      if (!file) {
        file = files.reduce((a, b) => (b.length > a.length ? b : a), files[0]);
      }
      const total = file.length;
      const contentType = mimeFor(file.name);
      const rangeHeader = req.headers.range;

      let start = 0;
      let end = total - 1;
      let statusCode = 200;
      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
        if (!match || (!match[1] && !match[2])) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }
        if (match[1]) {
          start = Number(match[1]);
          end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
        } else {
          // Suffix range (bytes=-N): serve the last N bytes, not from 0.
          const suffixLength = Number(match[2]);
          if (suffixLength <= 0) {
            res.writeHead(416, { 'Content-Range': `bytes */${total}` });
            res.end();
            return;
          }
          start = Math.max(total - suffixLength, 0);
        }
        if (start >= total || start > end) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }
        statusCode = 206;
      }
      // Exactly the requested bytes are served: the read stream is bounded
      // to [start, end] and truncates its final piece to the range length.
      serveBytes(req, res, engine, file, start, end, statusCode, contentType);
      return;
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end(err && err.message ? err.message : 'Torrent stream error');
      return;
    }
  }

  res.writeHead(404);
  res.end('Not found');
});

// Keep the guest-to-host socket warm between sequential media range
// requests instead of paying a reconnect after Node's 5s default idle
// timeout. Body and header shapes above are unchanged (HTTP/1.1 keep-alive
// is implicit with Content-Length responses).
server.keepAliveTimeout = 30000;

server.listen(PORT, '0.0.0.0', () => {
  console.log('NUVIO_STREAM_SERVER_READY');
});
