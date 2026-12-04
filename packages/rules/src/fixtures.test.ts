import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ReconcileDecisionsSlice } from '@satisfactories/model';
import { FIXTURES_META_DIR, localFixtures, upstreamFixtures } from '@satisfactories/fixtures';
import { dataset } from '@satisfactories/reference';
import { deriveFromView, summarize, type DerivedSummary } from './derive';
import { formatReport } from './report';
import { reconcile } from './reconcile';
import { snapshotViewFromRows } from './view';
import { importSaveFile } from './test/importSave';

// Opt-in full-save runs: each test skips when its save isn't on disk. Upstream saves come from
// `pnpm fixtures:fetch`; Rob's own go in fixtures/local/ (gitignored).
// Goldens: fixtures/golden/rules/<name>.json. Refresh after a deliberate rules change with
//   UPDATE_GOLDENS=1 pnpm --filter @satisfactories/rules test
const GOLDEN_DIR = join(FIXTURES_META_DIR, 'golden', 'rules');
const updating = process.env.UPDATE_GOLDENS === '1';

type RulesGolden = { goldenVersion: 1; fixture: string; sha256: string; summary: DerivedSummary };

async function run(path: string) {
  const imported = await importSaveFile(path);
  const t0 = performance.now();
  const view = snapshotViewFromRows(imported.tables);
  const derived = deriveFromView(view, dataset);
  const deriveMs = performance.now() - t0;
  return { imported, derived, deriveMs };
}

describe('rules on upstream fixture saves', () => {
  for (const fixture of upstreamFixtures()) {
    it(`${fixture.name} matches its rules golden`, async (ctx) => {
      if (!fixture.present) return ctx.skip(`${fixture.entry?.file} not downloaded: run pnpm fixtures:fetch`);
      const { derived, deriveMs } = await run(fixture.path);
      const summary = summarize(derived, dataset);
      const path = join(GOLDEN_DIR, `${fixture.name}.json`);
      await ctx.annotate(`derive ${deriveMs.toFixed(1)} ms`);
      if (updating) {
        mkdirSync(GOLDEN_DIR, { recursive: true });
        const golden: RulesGolden = { goldenVersion: 1, fixture: fixture.name, sha256: fixture.entry!.sha256, summary };
        writeFileSync(path, `${JSON.stringify(golden, null, 2)}\n`);
        return;
      }
      if (!existsSync(path)) throw new Error(`No rules golden for ${fixture.name}: run UPDATE_GOLDENS=1`);
      const golden = JSON.parse(readFileSync(path, 'utf8')) as RulesGolden;
      expect(golden.sha256).toBe(fixture.entry!.sha256);
      expect(summary).toEqual(golden.summary);
    });
  }

  it('is deterministic on a real save', async (ctx) => {
    const fixture = upstreamFixtures().find((f) => f.present);
    if (!fixture) return ctx.skip('no fixture downloaded: run pnpm fixtures:fetch');
    const { imported, derived } = await run(fixture.path);
    const shuffled = {
      ...imported.tables,
      buildable: [...imported.tables.buildable!].reverse(),
      component: [...imported.tables.component!].reverse(),
      edge: [...imported.tables.edge!].reverse(),
    };
    const again = deriveFromView(snapshotViewFromRows(shuffled), dataset);
    expect(again.lines).toEqual(derived.lines);
    expect(again.links).toEqual(derived.links);
    expect(again.manifolds.manifolds).toEqual(derived.manifolds.manifolds);
  });
});

describe("rules on Rob's local saves (fixtures/local/)", () => {
  const local = localFixtures();

  for (const fixture of local) {
    it(`local ${fixture.name}: writes the readable report`, async (ctx) => {
      const { imported, derived, deriveMs } = await run(fixture.path);
      const text = formatReport(derived, dataset, {
        title: `${imported.name} (session ${imported.sessionName}, save version ${imported.saveVersion})`,
        timings: { parse: imported.timings.parseMs, map: imported.timings.mapMs, derive: Math.round(deriveMs) },
      });
      const out = join(dirname(fixture.path), `${fixture.name}.rules.txt`);
      writeFileSync(out, text);
      await ctx.annotate(`report written to ${out}`);
    });
  }

  it('spike round 2 regression: Constructor 2147390204 → Assembler 2147091062 is a line → link (L33 Andarr)', async (ctx) => {
    const l33 = local.find((f) => /l33|andarr/i.test(f.name));
    if (!l33) return ctx.skip('no L33 Andarr save in fixtures/local/');
    const { derived } = await run(l33.path);
    const lineOf = (suffix: string) => derived.lines.find((l) => l.member_keys.some((k) => k.endsWith(suffix)));
    const from = lineOf('.Build_ConstructorMk1_C_2147390204');
    const to = lineOf('.Build_AssemblerMk1_C_2147091062');
    expect(from, 'constructor is in a line').toBeDefined();
    expect(to, 'assembler is in a line').toBeDefined();
    expect(from!.flags).not.toContain('unwired');
    expect(derived.links.some((k) => k.from_line === from!.fingerprint && k.to_line === to!.fingerprint)).toBe(true);
  });

  it('spike round 3: CeedaPak transport tables (schema v4)', async (ctx) => {
    const ceeda = local.find((f) => /ceeda/i.test(f.name));
    if (!ceeda) return ctx.skip('no CeedaPak save in fixtures/local/');
    const t = (await importSaveFile(ceeda.path)).tables;
    const count = <T>(rows: T[], key: (r: T) => string) => rows.reduce<Record<string, number>>((m, r) => ({ ...m, [key(r)]: (m[key(r)] ?? 0) + 1 }), {});
    expect(count(t.station!, (s) => s.type)).toEqual({ drone: 42, train: 17, truck: 6 });
    expect(count(t.station!.filter((s) => s.type === 'truck'), (s) => String(s.mode))).toEqual({ load: 2, unload: 4 });
    expect(count(t.platform!, (p) => p.mode)).toEqual({ load: 15, unload: 16 });
    // One unload platform has never unloaded: the game omits a zero rate, so it stays null.
    expect(t.platform!.filter((p) => p.smoothed_rate === null)).toHaveLength(1);
    expect(t.timetable_stop).toHaveLength(12);
    const truckStops = t.vehicle_route_station!.filter((r) => r.inferred);
    expect(count(truckStops, (r) => r.vehicle_key)).toEqual({
      'Persistent_Level:PersistentLevel.BP_Truck_C_2147362145': 3,
      'Persistent_Level:PersistentLevel.BP_Truck_C_2147459444': 2,
    });
    expect(t.drone_route).toHaveLength(22);
    expect(t.drone_route!.filter((d) => d.trip_seconds !== null)).toHaveLength(20);
  });

  it('Phase 4.1 acceptance: CeedaPak suggests its train, truck and drone links, and confirmed ones survive a re-import', async (ctx) => {
    const ceeda = local.find((f) => /ceeda/i.test(f.name));
    if (!ceeda) return ctx.skip('no CeedaPak save in fixtures/local/');
    const first = (await importSaveFile(ceeda.path)).tables;
    const base: Omit<ReconcileDecisionsSlice, 'links'> = { world_id: 'w', factories: [], lines: [], line_overrides: [], storage_roles: [], dismissals: [] };
    const audit = (t: typeof first, links: ReconcileDecisionsSlice['links']) =>
      reconcile({ ...base, links, view: snapshotViewFromRows(t), reference: dataset }).auditItems.filter((i) => i.type.startsWith('transport_link'));

    const items = audit(first, []);
    const byMedium = (m: string) => items.filter((i) => i.detail?.kind === 'transport_link' && i.detail.medium === m);
    // Every train route in the save (spike round 3 §2), one per station pair.
    const pairs = (m: string) => [...new Set(byMedium(m).map((i) => (i.detail?.kind === 'transport_link' ? `${i.detail.from_name} → ${i.detail.to_name}` : '')))].sort();
    expect(pairs('train')).toEqual([
      'GS - Coal 2 OUT → Iris - Coal IN 2',
      'GS - Coal OUT → Iris - Coal IN 1',
      'GS - Limestone OUT 1 → Iris - Limestone IN 1',
      'GS - SAM OUT → Iris - SAM IN',
      'TTS - Coal 1 → ST - Coal IN 1',
      'TTS - Quartz 1 → ST - Quartz IN',
    ]);
    expect(byMedium('truck').length).toBeGreaterThan(0);
    expect(byMedium('drone').length).toBeGreaterThan(0);
    expect(items.every((i) => i.type === 'transport_link_unconfirmed')).toBe(true);
    await ctx.annotate(`CeedaPak transport: ${byMedium('train').length} train, ${byMedium('truck').length} truck, ${byMedium('drone').length} drone`);

    // Confirm them all, then import the same save again (a fresh snapshot with the same keys).
    const links = items.map((i, n) => {
      const d = i.detail as Extract<NonNullable<typeof i.detail>, { kind: 'transport_link' }>;
      return { id: `lk${n}`, from: d.from, to: d.to, item_short: d.item_short, medium: d.medium, status: 'confirmed' as const };
    });
    const again = (await importSaveFile(ceeda.path)).tables;
    expect(audit(again, links)).toEqual([]);
  });

  it('performance: a full derive on CeedaPak takes under 2 s in Node', async (ctx) => {
    const ceeda = local.find((f) => /ceeda/i.test(f.name));
    if (!ceeda) return ctx.skip('no CeedaPak save in fixtures/local/');
    const imported = await importSaveFile(ceeda.path);
    const t0 = performance.now();
    deriveFromView(snapshotViewFromRows(imported.tables), dataset);
    const ms = performance.now() - t0;
    await ctx.annotate(`CeedaPak derive ${ms.toFixed(0)} ms (${imported.tables.buildable!.length} buildables, ${imported.tables.edge!.length} edges)`);
    console.log(`CeedaPak derive: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(2000);
  });
});
