// Performance benchmark: bundle sizes (raw + gzip) for dist/.
// Usage: bun run scripts/bench.mjs            (analyze existing dist/)
//        bun run scripts/bench.mjs --build    (timed `bun run build` first, then analyze)
// Prints a markdown table + JSON summary line. No deps beyond bun/node builtins.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, relative } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const dist = join(root, 'dist');

let buildMs = null;
if (process.argv.includes('--build')) {
  const t0 = performance.now();
  execFileSync('bun', ['run', 'build'], { cwd: root, stdio: 'inherit' });
  buildMs = Math.round(performance.now() - t0);
}
if (!existsSync(dist)) { console.error('dist/ missing - run bun run build first'); process.exit(1); }

function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p)); else out.push(p);
  }
  return out;
}

const indexHtml = readFileSync(join(dist, 'index.html'), 'utf8');
const entryAssets = [...indexHtml.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1].replace(/^\.\//, ''));
const isEntry = (rel) => entryAssets.some((a) => rel.endsWith(a));

const rows = walk(dist).map((p) => {
  const buf = readFileSync(p);
  const gz = gzipSync(buf, { level: 9 }).length;
  return { rel: relative(dist, p), raw: buf.length, gz, entry: isEntry(relative(dist, p)), mtime: statSync(p).mtimeMs };
}).sort((a, b) => b.raw - a.raw);

const totalRaw = rows.reduce((s, r) => s + r.raw, 0);
const totalGz = rows.reduce((s, r) => s + r.gz, 0);
const entryRows = rows.filter((r) => r.entry);
const eagerGz = entryRows.reduce((s, r) => s + r.gz, 0);
const jsEntry = entryRows.filter((r) => r.rel.endsWith('.js'));

const fmt = (n) => (n / 1024).toFixed(1) + ' KB';
console.log(`# Nuvio Web benchmark${buildMs !== null ? ` - cold build ${buildMs}ms` : ''}`);
console.log(`| file | raw | gzip | entry |`);
console.log(`|---|---:|---:|:---:|`);
for (const r of rows) console.log(`| ${r.rel} | ${fmt(r.raw)} | ${fmt(r.gz)} | ${r.entry ? 'yes' : ''} |`);
console.log(`| **TOTAL dist/** | **${fmt(totalRaw)}** | **${fmt(totalGz)}** | |`);
console.log(`| **EAGER (referenced by index.html)** | **${fmt(entryRows.reduce((s,r)=>s+r.raw,0))}** | **${fmt(eagerGz)}** | |`);
console.log(JSON.stringify({ buildMs, totalRaw, totalGz, eagerGz, eagerRaw: entryRows.reduce((s, r) => s + r.raw, 0), jsEntryRaw: jsEntry.reduce((s, r) => s + r.raw, 0), files: rows.length }));
