/**
 * Read a game Docs file and report what would change if it replaced the current reference dataset.
 * Writes nothing under data/ and changes nothing the app loads.
 *
 *   pnpm --filter @satisfactories/reference docs:report -- <path/to/en-US.json> \
 *     [--game-version 1.2.x.x] [--build-version 123456] [--out <dir>]
 *
 * Relative paths resolve from where you ran pnpm. Default output: fixtures/local/docs-report/
 * (gitignored): report.md, diff.json and reference-<datasetId>.json.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatDiffMarkdown, diffDatasets } from '../src/diff';
import { buildLegacyMap, type LegacyGameData, type LegacyOverrides } from '../src/legacy';
import { joinClassNames } from '../src/lookup';
import { readDocs } from '../src/normalize/docs';
import { descToBuild } from '../src/normalize/satisfactorytools';
import { ReferenceDatasetSchema } from '../src/schema';
import currentJson from '../data/reference-greeny-1.2.5.0.json';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(pkg, '../..');
const cwd = process.env.INIT_CWD ?? process.cwd();
const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;

function sortKeys(v: unknown): unknown {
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

function parseArgs(argv: string[]) {
  const args = argv.filter((a) => a !== '--');
  const opts: { file?: string; gameVersion: string; buildVersion: number | null; out: string } = {
    gameVersion: 'unknown',
    buildVersion: null,
    out: path.join(repo, 'fixtures/local/docs-report'),
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const next = () => {
      const v = args[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--game-version') opts.gameVersion = next();
    else if (a === '--build-version') {
      const n = Number(next());
      if (!Number.isInteger(n)) throw new Error('--build-version must be a whole number');
      opts.buildVersion = n;
    } else if (a === '--out') opts.out = path.resolve(cwd, next());
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else opts.file = path.resolve(cwd, a);
  }
  if (!opts.file) throw new Error('usage: docs:report -- <path/to/en-US.json> [--game-version X] [--build-version N] [--out DIR]');
  return { ...opts, file: opts.file };
}

const opts = parseArgs(process.argv.slice(2));
const current = ReferenceDatasetSchema.parse(currentJson);

// Same hand-maintained inputs build:data uses, so the diff is like for like.
const extra = readJson<{ extraction?: Record<string, { perMin: number; purity: boolean }> }>(path.join(pkg, 'sources/extra-extractors.json'));
const extractionOverrides = Object.fromEntries(Object.entries(extra.extraction ?? {}).map(([k, v]) => [descToBuild(k), v]));
const buildingAliases = readJson<{ aliases: Record<string, string> }>(path.join(pkg, 'sources/building-aliases.json')).aliases;

const { dataset, report } = readDocs(readFileSync(opts.file), {
  gameVersion: opts.gameVersion,
  buildVersion: opts.buildVersion,
  extractionOverrides,
  buildingAliases,
});
const diff = diffDatasets(current, dataset);

const count = (o: object) => Object.keys(o).length;
const md: string[] = [
  `# Docs file report`,
  '',
  `- File: \`${path.basename(opts.file)}\``,
  `- Dataset: \`${dataset.datasetId}\`, build ${dataset.buildVersion ?? 'unknown'}`,
  `- Read: ${count(dataset.items)} items, ${count(dataset.recipes)} machine recipes, ${count(dataset.buildings)} buildings, ${count(dataset.resources)} resources`,
  `- Current dataset: \`${current.datasetId}\`: ${count(current.items)} items, ${count(current.recipes)} recipes, ${count(current.buildings)} buildings, ${count(current.resources)} resources`,
  '',
  '## Skipped recipes',
  '',
  ...Object.entries(report.skippedRecipes).map(([reason, list]) => `- ${reason}: ${list.length}`),
  '',
  `## Warnings (${report.warnings.length})`,
  '',
  ...(report.warnings.length ? report.warnings.map((w) => `- ${w}`) : ['- none']),
  '',
  '## Native classes',
  '',
  `Used: ${report.nativeClasses.filter((n) => n.used).map((n) => `${n.name} (${n.classes})`).join(', ') || 'none'}`,
  '',
  `Not used: ${report.nativeClasses.filter((n) => !n.used).map((n) => `${n.name} (${n.classes})`).join(', ') || 'none'}`,
];

// Save classes from the spike (Rob's 1.2 save), if present.
const classNamesFixture = path.join(pkg, 'src/test/fixtures/class-names.json');
if (existsSync(classNamesFixture)) {
  const raw = readJson<unknown>(classNamesFixture);
  const names: string[] = Array.isArray(raw)
    ? (raw as string[])
    : ((raw as { classPaths?: string[]; shortNames?: string[] }).classPaths ?? (raw as { shortNames?: string[] }).shortNames ?? Object.keys(raw as object));
  const before = joinClassNames(current, names);
  const after = joinClassNames(dataset, names);
  const lost = after.unresolved.filter((c) => !before.unresolved.includes(c));
  md.push('', '## Save class join', '', `- Current: ${before.resolved}/${before.total}`, `- Docs: ${after.resolved}/${after.total}`);
  if (lost.length) md.push(`- Resolved today but not with Docs: ${lost.map((c) => `\`${c}\``).join(', ')}`);
}

// Today's app names → classes, against the Docs dataset.
const legacy = readJson<LegacyGameData>(path.join(repo, 'apps/web/src/data/satisfactory-game-data.json'));
const unlocks = Object.keys(readJson<Record<string, unknown>>(path.join(repo, 'apps/web/src/data/resource-unlocks.json')));
const overrides = readJson<LegacyOverrides>(path.join(pkg, 'sources/legacy-overrides.json'));
try {
  const { coverage } = buildLegacyMap(dataset, legacy, unlocks, overrides);
  md.push('', '## App name bridge', '');
  for (const k of ['items', 'buildings', 'recipes'] as const) {
    const c = coverage[k];
    md.push(`- ${k}: ${c.matched}/${c.total} (unmatched ${c.unmatched.length}${c.unmatched.length ? `: ${c.unmatched.slice(0, 20).join(', ')}` : ''})`);
  }
} catch (err) {
  md.push('', '## App name bridge', '', `- Could not build: ${(err as Error).message}`);
}

md.push('', formatDiffMarkdown(diff));

mkdirSync(opts.out, { recursive: true });
writeFileSync(path.join(opts.out, 'report.md'), `${md.join('\n').trimEnd()}\n`);
writeFileSync(path.join(opts.out, 'diff.json'), `${JSON.stringify(diff, null, 2)}\n`);
writeFileSync(path.join(opts.out, `reference-${dataset.datasetId}.json`), `${JSON.stringify(sortKeys(dataset), null, 2)}\n`);

const s = diff.sections;
console.log(
  `${dataset.datasetId}: items ${count(dataset.items)}, recipes ${count(dataset.recipes)}, buildings ${count(dataset.buildings)}, resources ${count(dataset.resources)}; warnings ${report.warnings.length}`,
);
for (const k of ['items', 'recipes', 'buildings', 'resources'] as const) {
  console.log(`vs ${current.datasetId} ${k}: ${s[k].unchanged} same, ${s[k].changed.length} changed, ${s[k].added.length} added, ${s[k].removed.length} removed`);
}
console.log(`report: ${path.join(opts.out, 'report.md')}`);
