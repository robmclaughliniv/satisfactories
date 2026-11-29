import type { ReferenceDataset } from '@satisfactories/reference';
import { summarize, type Derived } from './derive';
import { LINE_FLAGS } from './lines';
import { lineRates } from './rates';

const fmt = (x: number) => (Math.round(x * 10) / 10).toFixed(1);

/**
 * A plain-text summary of one derive, for Rob to check against what he knows in-game:
 * every suggested line with its recipe, machine count, items/min and power, then the links.
 */
export function formatReport(
  d: Derived,
  reference: ReferenceDataset,
  meta: { title: string; timings?: Record<string, number> } = { title: 'snapshot' },
): string {
  const s = summarize(d, reference);
  const itemName = (c: string) => reference.items[c]?.displayName ?? c;
  const buildingName = (c: string) =>
    reference.buildings[c]?.displayName ?? reference.buildings[reference.buildingAliases?.[c] ?? '']?.displayName ?? c;
  const rateList = (r: Record<string, number>) =>
    Object.entries(r)
      .map(([k, v]) => `${fmt(v)} ${itemName(k)}`)
      .join(', ') || 'nothing';

  const out: string[] = [];
  out.push(`# ${meta.title}`);
  if (meta.timings) {
    out.push(
      Object.entries(meta.timings)
        .map(([k, v]) => `${k} ${v} ms`)
        .join(' · '),
    );
  }
  out.push('');
  out.push(
    `Production machines ${s.productionMachines} (no recipe ${s.idleMachines}) · manifolds ${s.manifolds} · ` +
      `lines ${s.lines} · unwired machines ${s.unwiredMachines} · links ${s.links}`,
  );
  out.push(
    `Edges: belt ${s.edges.belt}, pipe ${s.edges.pipe}, direction inferred ${s.edges.inferred}, unknown ${s.edges.undirected}`,
  );
  out.push(`Flags: ${LINE_FLAGS.map((f) => `${f} ${s.flags[f]}`).join(', ')}`);
  out.push(`Power: production ${fmt(s.productionPowerMW)} MW, with extractors ${fmt(s.totalPowerMW)} MW (generators not counted)`);
  out.push('');

  const wired = d.lines.filter((l) => !l.flags.includes('unwired'));
  const label = new Map<string, string>();
  out.push(`## Lines (${wired.length})`);
  for (const l of wired) {
    const r = lineRates(l, d.view, reference);
    const name = `${l.recipe_name} (${l.member_keys.length} × ${buildingName(l.machine_class)})`;
    label.set(l.fingerprint, name);
    const flags = l.flags.length ? ` [${l.flags.join(', ')}]` : '';
    out.push(`- ${name}: makes ${rateList(r.products)}; uses ${rateList(r.ingredients)}; ${fmt(r.powerMW)} MW${flags}`);
  }
  out.push('');

  const unwired = d.lines.filter((l) => l.flags.includes('unwired'));
  if (unwired.length) {
    const byRecipe = new Map<string, number>();
    for (const l of unwired) byRecipe.set(l.recipe_name, (byRecipe.get(l.recipe_name) ?? 0) + 1);
    out.push(`## Unwired machines (${unwired.length})`);
    for (const [name, n] of [...byRecipe].sort((a, b) => (a[0] < b[0] ? -1 : 1))) out.push(`- ${name}: ${n}`);
    out.push('');
  }

  out.push(`## Links (${d.links.length})`);
  for (const k of d.links) {
    out.push(
      `- ${label.get(k.from_line) ?? k.from_line} → ${label.get(k.to_line) ?? k.to_line}: ${itemName(k.item_short)}, ` +
        `${fmt(k.source_rate)}/min made, ${fmt(k.demand_rate)}/min used, by ${k.medium}`,
    );
  }
  return `${out.join('\n')}\n`;
}
