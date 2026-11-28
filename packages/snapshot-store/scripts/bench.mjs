#!/usr/bin/env node
// Snapshot store benchmark: drives the `?debug=snapshot` panel in headless Chrome against a
// production build served by `vite preview`, and prints per-phase timings for the large
// synthetic preset. Production build, so Zod validation is off (it runs in dev only).
//
//   pnpm --filter @satisfactories/snapshot-store bench [-- --runs 3 --preset large --no-build --json out.json]
//   … bench -- --load '{"insertBatch":200}'   compare bulk-load variants (insertBatch, cacheKib,
//                                             rtreeOrdered, deferPrimaryKeys)
//
// Chrome: set PLAYWRIGHT_CHROMIUM_EXECUTABLE to a local Chrome, or run `playwright install chromium`.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const PRESET = opt('preset', 'large');
const RUNS = Number(opt('runs', '1'));
const BBOX_REPEATS = Number(opt('bbox-repeats', '5'));
const PORT = Number(opt('port', '4179'));
const JSON_OUT = opt('json', null);
const WRITE_TIMEOUT = 20 * 60_000;

const LOAD = opt('load', null); // bulk-load tuning JSON, baked into the build (see snapshot.worker.ts)

function run(cmd, cmdArgs, env = {}) {
  const r = spawnSync(cmd, cmdArgs, { cwd: repoRoot, stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${cmd} ${cmdArgs.join(' ')} failed (${r.status})`);
}

async function startPreview() {
  const child = spawn('pnpm', ['--filter', 'web', 'exec', 'vite', 'preview', '--port', String(PORT), '--strictPort'], {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const url = `http://localhost:${PORT}`;
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return { child, url };
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  child.kill();
  throw new Error(`vite preview did not start:\n${log}`);
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN;
};

async function waitIdle(page) {
  const busy = page.getByTestId('busy');
  await busy.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined);
  await busy.waitFor({ state: 'detached', timeout: WRITE_TIMEOUT });
  const err = page.getByTestId('debug-error');
  if (await err.count()) throw new Error(`debug panel error: ${await err.textContent()}`);
}

async function readWriteTable(page) {
  return page.getByTestId('write-timings').evaluate((table) => {
    const out = {};
    for (const tr of table.querySelectorAll('tr')) {
      const cells = [...tr.querySelectorAll('td')].map((td) => td.textContent ?? '');
      const ms = Number(cells[2]?.replace(/[^\d.]/g, ''));
      if (cells[0]) out[cells[0]] = ms;
    }
    return out;
  });
}

async function writeAndRead(page, testId) {
  const t0 = Date.now();
  console.log(`  ${testId}…`);
  await page.getByTestId(testId).click();
  await waitIdle(page);
  console.log(`  ${testId} done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  return readWriteTable(page);
}

async function bboxOnce(page) {
  await page.getByTestId('bbox-query').click();
  await waitIdle(page);
  return JSON.parse((await page.getByTestId('query-result').textContent()) ?? '{}');
}

async function oneRun(url, executablePath) {
  // A real profile on disk: an incognito context keeps OPFS in memory with a small quota, which
  // the large preset overflows on the third write.
  const profile = mkdtempSync(path.join(os.tmpdir(), 'snapshot-bench-'));
  const context = await chromium.launchPersistentContext(profile, { headless: true, executablePath });
  try {
    return await benchPage(context, url);
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

async function benchPage(context, url) {
  const page = context.pages()[0] ?? (await context.newPage());
  page.on('pageerror', (e) => console.error('[page]', e.message));
  page.on('console', (m) => {
    if (m.type() === 'warning' || m.type() === 'error') console.error(`[console.${m.type()}]`, m.text());
  });
  await page.goto(`${url}/?debug=snapshot`);
  await page.getByTestId('status-open-world').filter({ hasText: 'debug-synthetic' }).waitFor({ timeout: 60_000 });
  if ((await page.getByTestId('status-vfs').textContent()) !== 'opfs-sahpool') {
    throw new Error(`Expected opfs-sahpool, got ${await page.getByTestId('status-vfs').textContent()}`);
  }
  // Start from an empty world.
  await page.getByTestId('delete-db').click();
  await waitIdle(page);
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await waitIdle(page);

  const first = await writeAndRead(page, `write-${PRESET}`);
  const second = await writeAndRead(page, 'write-again');
  const third = await writeAndRead(page, 'write-again');
  const prev = await page.getByTestId('previous-snapshot').textContent();
  const cur = await page.getByTestId('current-snapshot').textContent();

  const rtree = [];
  const all = [];
  let counts = null;
  for (let i = 0; i < BBOX_REPEATS; i++) {
    const r = await bboxOnce(page);
    rtree.push(r.rtreeCategories.ms);
    all.push(r.allCategories.ms);
    counts = { rtree: r.rtreeCategories.count, all: r.allCategories.count };
  }
  return {
    first,
    second,
    third,
    snapshots: { current: cur, previous: prev },
    bbox: { rtreeMs: median(rtree), allMs: median(all), rtreeRuns: rtree, allRuns: all, counts },
  };
}

const fmt = (ms) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(2)} s` : '—');
const fmtMs = (ms) => (Number.isFinite(ms) ? `${Math.round(ms)} ms` : '—');

async function main() {
  if (LOAD) JSON.parse(LOAD); // fail early on bad JSON
  if (!flag('no-build')) run('pnpm', ['--filter', 'web', 'build'], LOAD ? { VITE_SNAPSHOT_LOAD: LOAD } : {});
  const { child, url } = await startPreview();
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined;
  const results = [];
  try {
    for (let i = 0; i < RUNS; i++) {
      console.log(`\nrun ${i + 1}/${RUNS} (${PRESET})…`);
      const r = await oneRun(url, executablePath);
      results.push(r);
      console.log(JSON.stringify(r, null, 2));
    }
  } finally {
    try {
      process.kill(-child.pid);
    } catch {
      child.kill();
    }
  }

  const total = (w) => w['worker total'];
  const rows = [
    ['first write', results.map((r) => total(r.first))],
    ['second write (rotation)', results.map((r) => total(r.second))],
    ['third write (rotation + prune)', results.map((r) => total(r.third))],
    ['  of which rotate/prune', results.map((r) => r.third.rotate)],
    ['bbox, R*Tree categories', results.map((r) => r.bbox.rtreeMs)],
    ['bbox, all categories', results.map((r) => r.bbox.allMs)],
  ];
  console.log(`\n| phase (${PRESET}, median of ${RUNS}${LOAD ? `, load ${LOAD}` : ''}) | time |\n| --- | --- |`);
  for (const [label, xs] of rows) {
    const m = median(xs);
    console.log(`| ${label} | ${label.startsWith('bbox') ? fmtMs(m) : fmt(m)} |`);
  }
  if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify({ preset: PRESET, runs: results }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
