import type { PlanParity } from './parity';
import type { PlanConversionReport } from './report';

const n = (v: number) => {
  const r = Math.round(v * 1000) / 1000;
  return Number.isInteger(r) ? String(r) : String(parseFloat(r.toFixed(3)));
};

/** Readable text for one world's conversion (CLI and the app's console helper). */
export function formatPlanReport(report: PlanConversionReport, parity?: PlanParity | null): string {
  const out: string[] = [];
  const c = report.counts;
  out.push(`# ${report.world_name} (${report.world_id})`);
  out.push(
    `Factories ${c.factories} · sections ${c.sections} · lines ${c.lines} · supply ${c.supply} · links ${c.links} · stations ${c.stations} · routes ${c.routes}`,
  );
  const origins = Object.entries(report.links_by_origin)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k} ${v}`)
    .join(', ');
  if (origins) out.push(`Links by origin: ${origins}`);
  out.push(
    `v10 ids: ${report.ids.total} (kept ${report.ids.kept}, folded ${report.ids.folded}, missing ${report.ids.missing.length})`,
  );
  if (report.ids.missing.length) out.push(`  MISSING: ${report.ids.missing.join(', ')}`);
  if (report.validation_errors.length) {
    out.push(`INVALID (${report.validation_errors.length}):`);
    report.validation_errors.forEach((e) => out.push(`  ${e}`));
  } else {
    out.push('Tables valid.');
  }

  const review = [
    ...report.lines_needs_review.map((l) => `  line ${l.name || l.id}: ${l.note}`),
    ...report.supply_needs_review.map((s) => `  supply ${s.id}: ${s.note}`),
    ...report.links_needs_review.map((l) => `  link ${l.id} (${l.item} ${n(l.rate)}/min): ${l.note}`),
  ];
  out.push(`Needs review: ${review.length}`);
  out.push(...review);
  if (report.unknown_names.items.length || report.unknown_names.recipes.length) {
    out.push(`Unknown names: items [${report.unknown_names.items.join(', ')}] · recipes [${report.unknown_names.recipes.join(', ')}]`);
  }
  if (report.fractional_counts.length) {
    out.push(`Fractional counts → whole machines + clock: ${report.fractional_counts.length}`);
    report.fractional_counts.forEach((f) => out.push(`  ${f.line_id}: ${n(f.count)} → ${f.machine_count} at ${n(f.clock * 100)}%`));
  }
  if (report.empty_sections.length) out.push(`Empty sections kept: ${report.empty_sections.map((s) => s.name).join(', ')}`);
  if (report.renamed_sections.length) {
    out.push(`Duplicate section names: ${report.renamed_sections.map((s) => `"${s.from}" → "${s.to}"`).join(', ')}`);
  }
  if (report.renamed_links.length) {
    out.push(`Repeated link ids renamed: ${report.renamed_links.map((l) => `${l.from} on ${l.line_id} → ${l.to}`).join(', ')}`);
  }
  if (report.supply_medium_unset.length) {
    out.push(`Supply with no belt/pipe medium: ${report.supply_medium_unset.map((s) => `${s.id} (was ${s.was})`).join(', ')}`);
  }

  out.push(`Transport folded into exports (D7): ${report.folded_transport.length}`);
  for (const f of report.folded_transport) {
    const diff = Math.abs(f.transport_rate - f.export_rate) > 0.01 ? ` · rate differed: ${f.kind} ${n(f.transport_rate)}, export ${n(f.export_rate)}` : '';
    out.push(`  ${f.kind} ${f.id}: ${f.from_factory_id} → ${f.to_factory_id} ${f.item}${diff}`);
  }
  if (report.transport_notes.length) {
    out.push('Transport notes:');
    report.transport_notes.forEach((t) => out.push(`  ${t.id}: ${t.note}`));
  }
  out.push(
    `Pins: ${report.pins.converted} converted${report.pins.calibration ? ` (calibration: ${report.pins.calibration})` : ''}, ${report.pins.skipped} not converted`,
  );
  out.push(
    `Open decisions: D8 uncommitted factories ${report.pending.dirty_factories.length}${
      report.pending.dirty_factories.length ? ` (${report.pending.dirty_factories.map((f) => f.name).join(', ')})` : ''
    } · D9 metric snapshots ${report.pending.metric_snapshots}`,
  );

  if (parity) {
    const byCause = { reference_switch: 0, needs_review: 0, conversion: 0 };
    for (const d of parity.deltas) for (const k of Object.keys(d.causes) as (keyof typeof byCause)[]) byCause[k]++;
    out.push(
      `Nameplate parity: ${parity.cells} factory×item cells, ${parity.deltas.length} differ by more than ${parity.tolerance}/min` +
        ` (reference switch ${byCause.reference_switch}, needs review ${byCause.needs_review}, conversion ${byCause.conversion})` +
        (parity.blocking ? ' · BLOCKING' : ''),
    );
    for (const d of parity.deltas) {
      const causes = Object.entries(d.causes)
        .map(([k, v]) => `${k} ${n(v as number)}`)
        .join(', ');
      out.push(`  ${d.factory_id} ${d.item} ${d.dir}: v10 ${n(d.v10)} → plan ${n(d.plan)} (${causes})`);
    }
    if (parity.v10_unknown_recipes.length) out.push(`  v10 recipes today's data doesn't know: ${parity.v10_unknown_recipes.join(', ')}`);
  }
  return out.join('\n');
}
