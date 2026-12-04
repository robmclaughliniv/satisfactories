/**
 * pnpm --filter @satisfactories/rules plan:report -- <file> [--json]
 *
 * Phase 5.1a shadow conversion, run on your own data. Reads nothing but the file, writes nothing.
 *
 * <file> is either
 *  - an app export (`*.satisfactories.json.gz`, Worlds → Export), or
 *  - an older JSON backup (`satisfactories-backup-*.json`, any schema version), or
 *  - `--sample`, the bundled Northern Stretch world.
 *
 * For each world with a manual plan it prints the conversion report and the nameplate parity
 * check (design §5.5–5.6). Pins aren't converted here (D11 waits for the calibration redo).
 * Relative paths are taken from where you ran pnpm (INIT_CWD), so repo-root paths work.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import {
  formatPlanReport,
  instantiateTemplate,
  parseBackupJson,
  parseExport,
  planFromV10,
  planParity,
  WorldTemplateSchema,
  type World,
} from '@satisfactories/model';
import { dataset } from '@satisfactories/reference';
import { appRecipeLookup, classRecipeLookup, planConversionContext } from '../src/planContext';

const args = process.argv.slice(2).filter((a) => a !== '--');
const json = args.includes('--json');
const sample = args.includes('--sample');
const files = args.filter((a) => !a.startsWith('--'));
if (!files.length && !sample) {
  console.error('usage: pnpm --filter @satisfactories/rules plan:report -- <export.json.gz | backup.json | --sample> [--json]');
  process.exit(2);
}
const base = process.env.INIT_CWD ?? process.cwd();
const webData = resolve(dirname(fileURLToPath(import.meta.url)), '../../../apps/web/src/data');
const appData = JSON.parse(readFileSync(resolve(webData, 'satisfactory-game-data.json'), 'utf8'));
const v10Recipes = appRecipeLookup(appData.recipes);
const ctx = planConversionContext();
const parityCtx = { v10Recipes, planRecipes: classRecipeLookup(dataset), itemClass: ctx.itemClass };

function worldsFrom(file: string): { label: string; worlds: World[]; skipped: string[] } {
  const bytes = readFileSync(file);
  const text = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes).toString('utf8') : bytes.toString('utf8');
  const raw = JSON.parse(text) as { format?: string };
  if (raw.format === 'satisfactories-export') {
    const env = parseExport(raw);
    const worlds: World[] = [];
    const skipped: string[] = [];
    for (const w of env.worlds) {
      if (w.decisions.manual_world) worlds.push(w.decisions.manual_world.data);
      else skipped.push(`${w.world.name} (no manual plan)`);
    }
    return { label: `export from app ${env.appVersion}, ${env.exportedAt}`, worlds, skipped };
  }
  const env = parseBackupJson(raw, v10Recipes);
  return { label: `v10 backup (schema ${env.schemaVersion})`, worlds: env.worlds, skipped: [] };
}

const inputs: Array<{ file: string; label: string; worlds: World[]; skipped: string[] }> = [];
if (sample) {
  const raw = JSON.parse(readFileSync(resolve(webData, 'templates/northern-stretch.json'), 'utf8'));
  inputs.push({ file: 'sample', label: 'bundled sample', worlds: [instantiateTemplate(WorldTemplateSchema.parse(raw), v10Recipes)], skipped: [] });
}
for (const f of files) {
  const file = resolve(base, f);
  inputs.push({ file, ...worldsFrom(file) });
}

let blocking = false;
const out: unknown[] = [];
for (const input of inputs) {
  if (!json) console.log(`== ${input.file} (${input.label})`);
  for (const s of input.skipped) if (!json) console.log(`Skipped: ${s}`);
  for (const world of input.worlds) {
    const t0 = performance.now();
    const { tables, report } = planFromV10(world, ctx);
    const parity = planParity(world, tables, parityCtx);
    const ms = Math.round(performance.now() - t0);
    if (parity.blocking || report.validation_errors.length || report.ids.missing.length) blocking = true;
    if (json) out.push({ file: input.file, ms, report, parity, tables });
    else console.log(`${formatPlanReport(report, parity)}\nConverted in ${ms} ms\n`);
  }
}
if (json) console.log(JSON.stringify(out, null, 2));
process.exit(blocking ? 1 : 0);
