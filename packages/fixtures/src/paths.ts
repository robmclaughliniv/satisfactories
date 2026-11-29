import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repo root, three levels up from this file (packages/fixtures/src). */
export const REPO_ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));

/** Committed fixture metadata: manifest.json and golden/. */
export const FIXTURES_META_DIR = join(REPO_ROOT, 'fixtures');

/**
 * Where downloaded saves live. `fixtures/` by default (its `.sav` files are gitignored);
 * `SATISFACTORIES_FIXTURES_DIR` points it elsewhere, e.g. a shared cache.
 */
export function fixturesDir(): string {
  const override = process.env.SATISFACTORIES_FIXTURES_DIR;
  return override ? resolve(override) : FIXTURES_META_DIR;
}

/** Rob's own saves: `fixtures/local/*.sav` (gitignored, never golden-checked). */
export function localFixturesDir(): string {
  return join(fixturesDir(), 'local');
}

export const MANIFEST_PATH = join(FIXTURES_META_DIR, 'manifest.json');
export const GOLDEN_DIR = join(FIXTURES_META_DIR, 'golden');
