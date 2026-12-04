import { describe, expect, it } from 'vitest';
import { localFixtures, upstreamFixtures } from '@satisfactories/fixtures';
import { dataset } from '@satisfactories/reference';
import { deriveFromView } from './derive';
import { diffSnapshots } from './diff';
import { reconcile } from './reconcile';
import { snapshotViewFromRows } from './view';
import { importSaveFile } from './test/importSave';

// Opt-in: each case skips when its save isn't on disk. Empty decisions (no factories, no lines):
// every machine is outside a factory, so the counts are the "first import" tray. A second run puts
// one factory over the whole save to exercise line_unmatched / unwired_machine / ambiguous_storage.
const WHOLE = [
  { x: -1e9, y: -1e9 },
  { x: 1e9, y: -1e9 },
  { x: 1e9, y: 1e9 },
  { x: -1e9, y: 1e9 },
];

async function runFixture(path: string) {
  const imported = await importSaveFile(path);
  const view = snapshotViewFromRows(imported.tables);
  const derived = deriveFromView(view, dataset);
  const empty = reconcile({ world_id: 'w', factories: [], lines: [], line_overrides: [], links: [], storage_roles: [], dismissals: [], view, reference: dataset, derived });
  const whole = reconcile({
    world_id: 'w',
    factories: [{ id: 'all', polygon: WHOLE, include: [], exclude: [] }],
    lines: [],
    line_overrides: [],
    links: [],
    storage_roles: [],
    dismissals: [],
    view,
    reference: dataset,
    derived,
  });
  const t0 = performance.now();
  const diff = diffSnapshots(view, view);
  const diffMs = performance.now() - t0;
  return { imported, view, empty, whole, diff, diffMs };
}

const fmt = (r: ReturnType<typeof reconcile>) =>
  Object.entries(r.stats.byType)
    .filter(([, n]) => n > 0)
    .map(([t, n]) => `${t} ${n}`)
    .join(', ') || 'none';

describe('reconcile on fixture saves (empty decisions)', () => {
  const saves = [...upstreamFixtures().filter((f) => f.present), ...localFixtures()];
  if (saves.length === 0) it.skip('no fixture saves on disk: run pnpm fixtures:fetch', () => {});
  for (const fixture of saves) {
    it(`${fixture.kind} ${fixture.name}: counts and timing`, async (ctx) => {
      const { view, empty, whole, diff, diffMs } = await runFixture(fixture.path);
      const line = `${fixture.name}: ${view.buildables.length} buildables; empty decisions → ${fmt(empty)} (${empty.stats.ms.toFixed(0)} ms); one whole-save factory → ${fmt(whole)} (${whole.stats.ms.toFixed(0)} ms); self-diff ${diffMs.toFixed(0)} ms`;
      await ctx.annotate(line);
      console.log(line);
      // nothing is inside a factory with no factories, so only unassigned_machine can show, plus
      // train/truck/drone routes between stations (those need no factory, Phase 4.1)
      const ok = new Set(['unassigned_machine', 'transport_link_unconfirmed']);
      expect(Object.entries(empty.stats.byType).filter(([t, n]) => !ok.has(t) && n > 0)).toEqual([]);
      expect(whole.stats.byType.unassigned_machine).toBe(0);
      expect(diff.added.length + diff.removed.length + diff.changed.length).toBe(0);
      expect(empty.stats.ms).toBeLessThan(1000);
      expect(whole.stats.ms).toBeLessThan(1000);
      expect(diffMs).toBeLessThan(1000);
    });
  }
});
