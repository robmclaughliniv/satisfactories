#!/usr/bin/env node
// pnpm map:tiles: cut a square map image (or an existing tile pyramid) into the hi-res base-map
// tiles the app draws over assets/map.jpg, and point the app at them.
//
//   pnpm map:tiles                                   build the tileset named in basemap-tiles.json
//                                                    from its pinned source (downloads it once)
//   pnpm map:tiles -- --source my-export.png --id ingame-16384
//                                                    your own export: any square PNG/JPEG/WebP that
//                                                    covers the in-game map frame (the same square
//                                                    as assets/map.jpg)
//   pnpm map:tiles -- --source path/to/pyramid --id x --levels 7 --layout zxy
//                                                    an existing {z}/{x}/{y} (or zyx) pyramid of
//                                                    256 px tiles, copied (re-encoded if not WebP)
//   pnpm map:tiles -- --upload <bucket>              also sync the tiles to s3://<bucket>/tiles/<id>/
//                                                    (needs the aws CLI signed in)
//
// Options: --levels N (default 6: 256 × 2^6 = 16384 px), --quality Q (WebP, default 78),
// --out DIR (default apps/web/public/tiles, gitignored), --attribution TEXT,
// --sha256 HEX (checked against a downloaded or local source), --no-config (don't rewrite
// apps/web/src/map/basemap-tiles.json).
//
// Output: <out>/<id>/{z}/{y}/{x}.webp plus <out>/<id>/tileset.json. Level 0 is one tile showing
// the whole frame; level N is 2^N × 2^N tiles. The tiles are never committed; production gets them
// from the deploy workflow (it builds and uploads a tileset whose source is a URL when the bucket
// doesn't have it yet) or from --upload.
//
// Behind an HTTPS proxy, Node's fetch only honours HTTPS_PROXY with NODE_USE_ENV_PROXY=1, so the
// script re-runs itself with it set.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
if (proxy && !process.env.NODE_USE_ENV_PROXY) {
  const r = spawnSync(process.execPath, ['--disable-warning=UNDICI-EHPA', fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, NODE_USE_ENV_PROXY: '1' },
  });
  process.exit(r.status ?? 1);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const configPath = join(root, 'apps/web/src/map/basemap-tiles.json');
const TILE = 256;
const PATH_TEMPLATE = '{z}/{y}/{x}.webp';

// `pnpm map:tiles -- --x` passes the `--` through; drop it so the flags after it still count.
const argv = process.argv.slice(2);
if (argv[0] === '--') argv.shift();
const { values: opts } = parseArgs({
  args: argv,
  options: {
    source: { type: 'string' },
    id: { type: 'string' },
    levels: { type: 'string' },
    quality: { type: 'string' },
    out: { type: 'string' },
    attribution: { type: 'string' },
    sha256: { type: 'string' },
    layout: { type: 'string' },
    upload: { type: 'string' },
    'no-config': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (opts.help) {
  const text = await readFile(fileURLToPath(import.meta.url), 'utf8');
  console.log(text.split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(0);
}

const current = existsSync(configPath) ? JSON.parse(await readFile(configPath, 'utf8')) : null;
// With no --source, rebuild the configured tileset from its pinned source.
const fromConfig = !opts.source;
if (fromConfig && !current?.source?.url) fail(`No --source given and ${rel(configPath)} names no source URL.`);
const source = opts.source ?? current.source.url;
const id = opts.id ?? (fromConfig ? current.id : null);
if (!id || !/^[a-z0-9][a-z0-9._-]*$/.test(id)) fail('--id is required: lower-case letters, digits, ".", "_" or "-" (it becomes part of the URL).');
const levels = int(opts.levels ?? (fromConfig ? String(current.levels) : '6'), 'levels', 1, 9);
const quality = int(opts.quality ?? '78', 'quality', 1, 100);
const sha256 = opts.sha256 ?? (fromConfig ? current.source.sha256 : undefined);
const attribution = opts.attribution ?? (fromConfig || current?.id === id ? current?.attribution : undefined) ?? '';
const outRoot = resolve(opts.out ?? join(root, 'apps/web/public/tiles'));
const outDir = join(outRoot, id);
const size = TILE * 2 ** levels;

const started = Date.now();
const isUrl = /^https:\/\//.test(source);
const localSource = isUrl ? await download(source, sha256) : resolve(source);
if (!isUrl && sha256) await checkSha(localSource, sha256);
const info = await stat(localSource).catch(() => fail(`Source not found: ${source}`));

await rm(outDir, { recursive: true, force: true });
await mkdir(outRoot, { recursive: true });
if (info.isDirectory()) await copyPyramid(localSource, outDir);
else await cutImage(localSource, outDir);

const tileset = {
  id,
  levels,
  tileSize: TILE,
  path: PATH_TEMPLATE,
  attribution,
  source: isUrl ? { url: source, ...(sha256 ? { sha256 } : {}) } : { file: basename(source) },
};
const { count, bytes } = await tally(outDir);
// Written last: its presence in the bucket is how the deploy workflow knows the upload finished.
await writeFile(join(outDir, 'tileset.json'), JSON.stringify({ ...tileset, tiles: count, bytes }, null, 2) + '\n');
console.log(`${id}: ${count} tiles, ${(bytes / 1e6).toFixed(1)} MB, levels 0–${levels} (${size} px) in ${((Date.now() - started) / 1000).toFixed(0)} s → ${rel(outDir)}`);

if (!opts['no-config']) {
  // Keep `source.url` only for a tileset CI can rebuild; a local export has to be uploaded with --upload.
  const config = { ...tileset, source: isUrl ? tileset.source : null };
  await writeFile(configPath, JSON.stringify(config, null, 2) + '\n');
  console.log(`Pointed the app at ${id} (${rel(configPath)}).`);
}

if (opts.upload) upload(opts.upload, outDir, id);

// ---------------------------------------------------------------------------------------------

async function cutImage(file, dir) {
  const { default: sharp } = await import('sharp');
  sharp.concurrency(0);
  const img = sharp(file, { limitInputPixels: false, unlimited: true });
  const meta = await img.metadata();
  if (meta.width !== meta.height) {
    fail(`The source is ${meta.width} × ${meta.height} px. It must be square and cover the in-game map frame (the same square as assets/map.jpg).`);
  }
  if (meta.width < size) console.warn(`Note: the source is ${meta.width} px, smaller than level ${levels} (${size} px); the deepest tiles are upscaled.`);
  console.log(`Cutting ${basename(file)} (${meta.width} px) into levels 0–${levels}…`);
  // Google layout: {z}/{y}/{x}, level 0 = one tile for the whole image. Keep every tile (no
  // blank skipping): a missing tile would show the 2400 px image through a hole.
  await img
    .resize(size, size, { kernel: 'lanczos3' })
    .webp({ quality, effort: 4 })
    .tile({ size: TILE, layout: 'google', skipBlanks: -1, container: 'fs' })
    .toFile(dir);
  // libvips writes a blank.png alongside a Google pyramid; it is not part of the tileset.
  await rm(join(dir, 'blank.png'), { force: true });
  const deepest = (await readdir(dir)).filter((d) => /^\d+$/.test(d)).map(Number).sort((a, b) => b - a)[0];
  if (deepest !== levels) fail(`Expected levels 0–${levels}, libvips wrote 0–${deepest}.`);
}

async function copyPyramid(src, dir) {
  const layout = opts.layout ?? 'zxy';
  if (layout !== 'zxy' && layout !== 'zyx') fail('--layout is zxy ({z}/{x}/{y}) or zyx ({z}/{y}/{x}).');
  const { default: sharp } = await import('sharp');
  let n = 0;
  for (let z = 0; z <= levels; z++) {
    const across = 2 ** z;
    for (let a = 0; a < across; a++) {
      for (let b = 0; b < across; b++) {
        const [x, y] = layout === 'zxy' ? [a, b] : [b, a];
        const found = await findTile(join(src, String(z), String(a)), String(b));
        if (!found) fail(`Missing tile ${z}/${a}/${b} in ${src} (layout ${layout}).`);
        const to = join(dir, String(z), String(y), `${x}.webp`);
        await mkdir(dirname(to), { recursive: true });
        if (extname(found) === '.webp') await copyFile(found, to);
        else await sharp(found).resize(TILE, TILE, { fit: 'fill' }).webp({ quality }).toFile(to);
        n++;
      }
    }
  }
  console.log(`Copied ${n} tiles from ${src}.`);
}

async function findTile(folder, name) {
  for (const ext of ['.webp', '.png', '.jpg', '.jpeg']) {
    const p = join(folder, name + ext);
    if (existsSync(p)) return p;
  }
  return null;
}

async function tally(dir) {
  let count = 0;
  let bytes = 0;
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.webp')) continue;
    count++;
    bytes += (await stat(join(entry.parentPath, entry.name))).size;
  }
  return { count, bytes };
}

async function download(url, expected) {
  const cacheDir = join(root, 'node_modules/.cache/map-tiles');
  await mkdir(cacheDir, { recursive: true });
  const file = join(cacheDir, `${createHash('sha256').update(url).digest('hex').slice(0, 12)}-${basename(new URL(url).pathname)}`);
  if (existsSync(file) && (!expected || (await sha(file)) === expected)) {
    console.log(`Using cached ${rel(file)}`);
    return file;
  }
  console.log(`Downloading ${url}…`);
  const res = await fetch(url);
  if (!res.ok || !res.body) fail(`Download failed: HTTP ${res.status}`);
  const part = `${file}.part`;
  await pipeline(Readable.fromWeb(res.body), createWriteStream(part));
  if (expected) await checkSha(part, expected);
  await rename(part, file);
  return file;
}

async function checkSha(file, expected) {
  const got = await sha(file);
  if (got !== expected.toLowerCase()) fail(`SHA-256 mismatch for ${basename(file)}: expected ${expected}, got ${got}`);
}

async function sha(file) {
  const h = createHash('sha256');
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
}

function upload(bucket, dir, tilesetId) {
  const dest = `s3://${bucket.replace(/^s3:\/\//, '').replace(/\/+$/, '')}/tiles/${tilesetId}/`;
  const run = (args) => {
    console.log(`aws ${args.join(' ')}`);
    const r = spawnSync('aws', args, { stdio: 'inherit' });
    if (r.status !== 0) fail('aws CLI failed.');
  };
  // A tileset id never changes content, so the tiles can be cached for good.
  const cache = 'public, max-age=31536000, immutable';
  run(['s3', 'sync', dir, dest, '--exclude', '*', '--include', '*.webp', '--content-type', 'image/webp', '--cache-control', cache, '--only-show-errors']);
  run(['s3', 'cp', join(dir, 'tileset.json'), `${dest}tileset.json`, '--content-type', 'application/json', '--cache-control', 'public, max-age=300']);
}

function int(v, name, lo, hi) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) fail(`--${name} must be a whole number from ${lo} to ${hi}.`);
  return n;
}

function rel(p) {
  return p.startsWith(root) ? p.slice(root.length + 1) : p;
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}
