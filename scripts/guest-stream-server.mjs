import http from 'node:http';
import torrentStream from 'torrent-stream';

const PORT = 11470;
const engines = new Map();

function mimeFor(name = '') {
  const lower = name.toLowerCase();
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.avi')) return 'video/x-msvideo';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  return 'application/octet-stream';
}

function getEngine(infoHash) {
  let entry = engines.get(infoHash);
  if (entry) return entry;
  const magnet = `magnet:?xt=urn:btih:${encodeURIComponent(infoHash)}`;
  const engine = torrentStream(magnet, {
    path: '/tmp/nuvio-torrents',
    connections: 40,
  });
  const readyPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Torrent metadata timed out')), 45000);
    engine.on('ready', () => {
      clearTimeout(timer);
      resolve(engine);
    });
    engine.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  entry = { engine, readyPromise };
  engines.set(infoHash, entry);
  return entry;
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
      const { readyPromise } = getEngine(infoHash);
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

      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
        if (!match) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
        if (start >= total || start > end) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }
        const chunkLength = end - start + 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(chunkLength),
          'Content-Type': contentType,
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = file.createReadStream({ start, end });
        stream.on('error', () => res.destroy());
        req.on('close', () => stream.destroy());
        stream.pipe(res);
      } else {
        res.writeHead(200, {
          'Accept-Ranges': 'bytes',
          'Content-Length': String(total),
          'Content-Type': contentType,
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = file.createReadStream();
        stream.on('error', () => res.destroy());
        req.on('close', () => stream.destroy());
        stream.pipe(res);
      }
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

server.listen(PORT, '0.0.0.0', () => {
  console.log('NUVIO_STREAM_SERVER_READY');
});
