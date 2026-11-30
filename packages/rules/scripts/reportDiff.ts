/**
 * `pnpm --filter @satisfactories/rules report:diff -- before.sav after.sav`: what changed between
 * two saves of the same world, the way Phase 3's "What changed" step sees it, plus the audit tray
 * with empty decisions (every machine outside a factory) and with one whole-save factory.
 */
import { basename, resolve } from 'node:path';
import { dataset } from '@satisfactories/reference';
import { deriveFromView, diffSnapshots, factoryChangeSummaries, reconcile, snapshotViewFromRows, worldMembership } from '../src/index';
import { importSaveFile } from '../src/test/importSave';

// Relative paths are taken from where you ran pnpm (INIT_CWD), like `report`.
const base = process.env.INIT_CWD ?? process.cwd();
const [a, b] = process.argv
  .slice(2)
  .filter((x) => x !== '--')
  .map((f) => resolve(base, f));
if (!a || !b) {
  console.error('usage: report:diff -- <before.sav> <after.sav>');
  process.exit(2);
}
const WHOLE = [
  { x: -1e9, y: -1e9 },
  { x: 1e9, y: -1e9 },
  { x: 1e9, y: 1e9 },
  { x: -1e9, y: 1e9 },
];
const factories = [{ id: 'whole save', polygon: WHOLE, include: [], exclude: [] }];
const name = (c: string) => dataset.buildings[c]?.displayName ?? c.replace(/^Build_/, '').replace(/_C$/, '');
const item = (i: string) => dataset.items[i]?.displayName ?? i;

const [ia, ib] = [await importSaveFile(a), await importSaveFile(b)];
const [va, vb] = [snapshotViewFromRows(ia.tables), snapshotViewFromRows(ib.tables)];
let t = performance.now();
const diff = diffSnapshots(va, vb, { previous: basename(a), current: basename(b) });
const diffMs = performance.now() - t;
const [summary] = factoryChangeSummaries({
  diff,
  prev: { view: va, membership: worldMembership(va, factories).members },
  curr: { view: vb, membership: worldMembership(vb, factories).members },
  reference: dataset,
});
const derived = deriveFromView(vb, dataset);
t = performance.now();
const r = reconcile({ world_id: 'w', factories, lines: [], line_overrides: [], links: [], storage_roles: [], dismissals: [], view: vb, reference: dataset, derived });
const recMs = performance.now() - t;

const out: string[] = [];
out.push(`${basename(a)} → ${basename(b)}`);
out.push(`buildables ${va.buildables.length} → ${vb.buildables.length}: +${diff.added.length} added, −${diff.removed.length} removed, ${diff.changed.length} changed, ${diff.unchanged} unchanged (diff ${diffMs.toFixed(0)} ms)`);
const byField: Record<string, number> = {};
for (const c of diff.changed) for (const f of c.fields) byField[f] = (byField[f] ?? 0) + 1;
out.push(`changed by field: ${Object.entries(byField).map(([f, n]) => `${f} ${n}`).join(', ') || 'none'}`);
const fmtClasses = (rec: Record<string, number>, sign: string) =>
  Object.entries(rec)
    .sort((x, y) => y[1] - x[1])
    .slice(0, 12)
    .map(([c, n]) => `${sign}${n} ${name(c)}`)
    .join(', ');
out.push('', 'Member machines (production, extractors, generators, stations, storage):');
out.push(`  added: ${fmtClasses(summary.added, '+') || 'none'}`);
out.push(`  removed: ${fmtClasses(summary.removed, '−') || 'none'}`);
out.push('', 'Output changes (whole save, per min):');
for (const d of summary.item_rates.slice(0, 25)) out.push(`  ${item(d.item_short)}: ${d.before.toFixed(1)} → ${d.after.toFixed(1)}`);
if (summary.item_rates.length === 0) out.push('  none');
out.push('', `Audit tray with one whole-save factory and no lines (${recMs.toFixed(0)} ms):`);
for (const [type, n] of Object.entries(r.stats.byType)) if (n > 0) out.push(`  ${type}: ${n}`);
console.log(out.join('\n'));
