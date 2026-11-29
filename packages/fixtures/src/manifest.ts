import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { fixturesDir, localFixturesDir, MANIFEST_PATH } from './paths';

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);

export const FixtureEntrySchema = z.object({
  /** Stable id, also the golden file's name: `golden/<name>.json`. */
  name: z.string().regex(/^[A-Za-z0-9._-]+$/),
  /** File name upstream and in `fixtures/`. */
  file: z.string().regex(/^[^/\\]+\.sav$/),
  bytes: z.number().int().positive(),
  sha256: Sha256,
  game: z.string(),
  notes: z.string(),
});
export type FixtureEntry = z.infer<typeof FixtureEntrySchema>;

export const FixtureManifestSchema = z.object({
  manifestVersion: z.literal(1),
  source: z.object({
    /** `owner/repo` on GitHub. */
    repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
    license: z.string(),
    /** Human-readable tag; `commit` is what downloads pin to. */
    ref: z.string(),
    commit: z.string().regex(/^[0-9a-f]{40}$/),
    /** Folder inside the repo. */
    path: z.string(),
  }),
  fixtures: z.array(FixtureEntrySchema).min(1),
});
export type FixtureManifest = z.infer<typeof FixtureManifestSchema>;

export function readManifest(path = MANIFEST_PATH): FixtureManifest {
  return FixtureManifestSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

/** The pinned raw download URL for one fixture (what `pnpm fixtures:fetch` uses). */
export function fixtureUrl(manifest: FixtureManifest, entry: FixtureEntry): string {
  const { repo, commit, path } = manifest.source;
  return `https://raw.githubusercontent.com/${repo}/${commit}/${path}/${encodeURIComponent(entry.file)}`;
}

export type FixtureFile = {
  /** `upstream` = from the manifest, golden-checked; `local` = `fixtures/local/`, no golden. */
  kind: 'upstream' | 'local';
  name: string;
  path: string;
  /** False when the file isn't on disk (run `pnpm fixtures:fetch`). Always true for local. */
  present: boolean;
  /** Manifest entry, upstream only. */
  entry: FixtureEntry | null;
};

/** Manifest fixtures with where they'd be on disk. A size mismatch counts as absent. */
export function upstreamFixtures(manifest: FixtureManifest = readManifest()): FixtureFile[] {
  const dir = fixturesDir();
  return manifest.fixtures.map((entry) => {
    const path = join(dir, entry.file);
    const present = existsSync(path) && statSync(path).size === entry.bytes;
    return { kind: 'upstream', name: entry.name, path, present, entry };
  });
}

/** Every `*.sav` in `fixtures/local/`, sorted by name. Empty when the folder doesn't exist. */
export function localFixtures(): FixtureFile[] {
  const dir = localFixturesDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.sav'))
    .sort()
    .map((f) => ({ kind: 'local', name: f.slice(0, -'.sav'.length), path: join(dir, f), present: true, entry: null }));
}

export function sha256Hex(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * Reads a fixture as an `ArrayBuffer` (what `SaveReader` takes). For upstream fixtures it
 * checks the SHA-256 against the manifest, so a corrupted download fails loudly.
 */
export function readFixture(fixture: FixtureFile): ArrayBuffer {
  const buf = readFileSync(fixture.path);
  if (fixture.entry) {
    const got = sha256Hex(buf);
    if (got !== fixture.entry.sha256) {
      throw new Error(
        `${fixture.entry.file}: sha256 ${got} doesn't match the manifest (${fixture.entry.sha256}). Run pnpm fixtures:fetch --force.`,
      );
    }
  }
  // Copy into a fresh ArrayBuffer: Node's Buffer may share a larger pool.
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}
