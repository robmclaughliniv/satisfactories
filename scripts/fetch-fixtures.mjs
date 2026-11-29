#!/usr/bin/env node
// pnpm fixtures:fetch: download the upstream test saves listed in fixtures/manifest.json
// at the pinned commit into fixtures/ (gitignored), verifying size and SHA-256.
//
//   pnpm fixtures:fetch               fetch what's missing or doesn't match
//   pnpm fixtures:fetch --force       fetch everything again
//   pnpm fixtures:fetch --check       verify only, download nothing (exit 1 if any is missing or wrong)
//   pnpm fixtures:fetch Another-1-2   only the named fixtures
//
// No dependencies. Behind an HTTPS proxy, Node's fetch only honours HTTPS_PROXY with
// NODE_USE_ENV_PROXY=1, so the script re-runs itself with it set.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
if (proxy && !process.env.NODE_USE_ENV_PROXY) {
  const r = spawnSync(process.execPath, ['--disable-warning=UNDICI-EHPA', fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, NODE_USE_ENV_PROXY: '1' },
  });
  process.exit(r.status ?? 1);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixturesDir = process.env.SATISFACTORIES_FIXTURES_DIR
  ? resolve(process.env.SATISFACTORIES_FIXTURES_DIR)
  : join(root, 'fixtures');
const manifest = JSON.parse(await readFile(join(root, 'fixtures', 'manifest.json'), 'utf8'));

const args = process.argv.slice(2);
const force = args.includes('--force');
const checkOnly = args.includes('--check');
const only = args.filter((a) => !a.startsWith('--'));

const unknown = only.filter((n) => !manifest.fixtures.some((f) => f.name === n || f.file === n));
if (unknown.length) {
  console.error(`Unknown fixture(s): ${unknown.join(', ')}. Known: ${manifest.fixtures.map((f) => f.name).join(', ')}`);
  process.exit(2);
}
const wanted = manifest.fixtures.filter((f) => only.length === 0 || only.includes(f.name) || only.includes(f.file));

const { repo, commit, path } = manifest.source;
const urlFor = (f) => `https://raw.githubusercontent.com/${repo}/${commit}/${path}/${encodeURIComponent(f.file)}`;
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function matches(file, f) {
  if (!existsSync(file)) return false;
  const buf = await readFile(file);
  return buf.length === f.bytes && sha256(buf) === f.sha256;
}

async function download(f) {
  const url = urlFor(f);
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length !== f.bytes) throw new Error(`size ${buf.length}, expected ${f.bytes}`);
      const got = sha256(buf);
      if (got !== f.sha256) throw new Error(`sha256 ${got}, expected ${f.sha256}`);
      return buf;
    } catch (e) {
      lastError = e;
      if (attempt < 4) await sleep(500 * 2 ** attempt);
    }
  }
  throw lastError;
}

await mkdir(fixturesDir, { recursive: true });
let failed = 0;
for (const f of wanted) {
  const target = join(fixturesDir, f.file);
  const ok = await matches(target, f);
  if (checkOnly) {
    console.log(`${ok ? 'ok     ' : 'MISSING'} ${f.file}`);
    if (!ok) failed++;
    continue;
  }
  if (ok && !force) {
    console.log(`cached  ${f.file}`);
    continue;
  }
  try {
    const buf = await download(f);
    const part = `${target}.part`;
    await writeFile(part, buf);
    await rename(part, target);
    console.log(`fetched ${f.file} (${buf.length} bytes)`);
  } catch (e) {
    failed++;
    await rm(`${target}.part`, { force: true });
    console.error(`FAILED  ${f.file}: ${e instanceof Error ? e.message : e}`);
  }
}

console.log(`\n${wanted.length - failed}/${wanted.length} fixtures ready in ${fixturesDir} (${repo}@${commit.slice(0, 12)})`);
process.exit(failed ? 1 : 0);
