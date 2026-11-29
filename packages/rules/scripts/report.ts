/**
 * pnpm --filter @satisfactories/rules report -- fixtures/local/<file>.sav [--json]
 *
 * Imports a save in Node (same parse and mapping as the app), runs the rules and prints the
 * readable report: lines with recipe names, member counts, items/min, power, then links.
 * Relative paths are taken from where you ran pnpm (INIT_CWD), so repo-root paths work.
 */
import { resolve } from 'node:path';
import { dataset } from '@satisfactories/reference';
import { deriveFromView, formatReport, snapshotViewFromRows, summarize } from '../src/index';
import { importSaveFile } from '../src/test/importSave';

const args = process.argv.slice(2).filter((a) => a !== '--');
const json = args.includes('--json');
const files = args.filter((a) => !a.startsWith('--'));
if (!files.length) {
  console.error('usage: pnpm --filter @satisfactories/rules report -- <save.sav> [more.sav] [--json]');
  process.exit(2);
}
const base = process.env.INIT_CWD ?? process.cwd();

for (const file of files) {
  const path = resolve(base, file);
  const imported = await importSaveFile(path);
  const t0 = performance.now();
  const view = snapshotViewFromRows(imported.tables);
  const derived = deriveFromView(view, dataset);
  const deriveMs = Math.round(performance.now() - t0);
  const timings = { parse: imported.timings.parseMs, map: imported.timings.mapMs, derive: deriveMs };
  if (json) {
    console.log(JSON.stringify({ file: path, timings, summary: summarize(derived, dataset), lines: derived.lines, links: derived.links }, null, 2));
  } else {
    console.log(
      formatReport(derived, dataset, {
        title: `${imported.name} (session ${imported.sessionName}, save version ${imported.saveVersion})`,
        timings,
      }),
    );
  }
}
