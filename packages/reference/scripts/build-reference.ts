/**
 * sources/ → data/. Deterministic: sorted keys, 2-space JSON, trailing newline.
 * Run: pnpm --filter @satisfactories/reference build:data
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLegacyMap, type LegacyGameData, type LegacyOverrides } from '../src/legacy';
import { fromSatisfactoryTools } from '../src/normalize/satisfactorytools';
import { LegacyNameMapSchema, ReferenceDatasetSchema } from '../src/schema';
import { CURRENT_SOURCE } from '../src/current';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(pkg, '../..');
const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;

export function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.keys(v as object)
        .sort()
        .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}
const writeJson = (p: string, v: unknown) => writeFileSync(p, `${JSON.stringify(sortKeys(v), null, 2)}\n`);

const extra = readJson<{ extractors: string[]; extraction?: Record<string, { perMin: number; purity: boolean }> }>(
  path.join(pkg, 'sources/extra-extractors.json'),
);

const buildingAliases = readJson<{ aliases: Record<string, string> }>(path.join(pkg, 'sources/building-aliases.json')).aliases;

const dataset = ReferenceDatasetSchema.parse({
  ...fromSatisfactoryTools(readJson(path.join(pkg, 'sources', CURRENT_SOURCE.file)), {
    datasetId: CURRENT_SOURCE.datasetId,
    gameVersion: CURRENT_SOURCE.gameVersion,
    extraExtractors: extra.extractors,
    extractionOverrides: extra.extraction,
  }),
  buildingAliases,
});
writeJson(path.join(pkg, 'data', `reference-${dataset.datasetId}.json`), dataset);

const legacy = readJson<LegacyGameData>(path.join(repo, 'apps/web/src/data/satisfactory-game-data.json'));
const unlocks = Object.keys(readJson<Record<string, unknown>>(path.join(repo, 'apps/web/src/data/resource-unlocks.json')));
const overrides = readJson<LegacyOverrides>(path.join(pkg, 'sources/legacy-overrides.json'));
const { map, coverage } = buildLegacyMap(dataset, legacy, unlocks, overrides);
writeJson(path.join(pkg, 'data/legacy-name-map.json'), LegacyNameMapSchema.parse(map));
writeJson(path.join(pkg, 'data/legacy-coverage.json'), coverage);

const count = (o: object) => Object.keys(o).length;
console.log(
  `${dataset.datasetId}: items ${count(dataset.items)}, recipes ${count(dataset.recipes)}, buildings ${count(dataset.buildings)}, resources ${count(dataset.resources)}`,
);
for (const k of ['items', 'buildings', 'recipes'] as const) {
  const c = coverage[k];
  console.log(
    `legacy ${k}: ${c.matched}/${c.total} (overrides ${c.overridden.length}, unmatched ${c.unmatched.length}, ambiguous ${c.ambiguous.length})`,
  );
}
console.log(`resource-unlocks: ${coverage.resourceUnlocks.matched}/${coverage.resourceUnlocks.total}`);
