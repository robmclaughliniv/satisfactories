// Roadmap 4.2: worldBalance on the in-memory engine matches the rules run over the same rows, and
// splits machines by factory with the same precedence as factoryMembership.
import { describe, expect, it } from 'vitest';
import type { InventoryItemRow, ResourceNodeRow } from '@satisfactories/model';
import { readFixture, upstreamFixtures } from '@satisfactories/fixtures';
import { dataset } from '@satisfactories/reference';
import { snapshotViewFromRows, worldBalance, worldMembership } from '@satisfactories/rules';
import { generateSyntheticSnapshot } from '../synthetic';
import { memoryEngine } from '../test/helpers';
import type { FactoryShapeInput, WorldPointCm } from '../types';

const square = (cx: number, cy: number, r: number): WorldPointCm[] => [
  { x: cx - r, y: cy - r },
  { x: cx + r, y: cy - r },
  { x: cx + r, y: cy + r },
  { x: cx - r, y: cy + r },
];

const strip = <T extends { deriveMs: unknown; ms: unknown; names: unknown }>({ deriveMs: _d, ms: _m, names: _n, ...rest }: T) => rest;

describe('worldBalance on a synthetic snapshot', () => {
  it('matches the rules over the same rows and derives once per snapshot', async () => {
    const g = generateSyntheticSnapshot({ saveIdentifier: 'b', preset: 'small' });
    const { engine } = memoryEngine({ devValidate: false });
    await engine.open('w');
    await engine.writeSnapshot(g.snapshot, g.tables);
    const sid = g.snapshot.id;
    const factories: FactoryShapeInput[] = [
      { id: 'a', polygon: square(0, 0, 200_000), include: [], exclude: [] },
      { id: 'b', polygon: square(100_000, 0, 200_000), include: [], exclude: [] },
    ];
    const got = await engine.worldBalance(sid, factories);
    expect(got.deriveMs).not.toBeNull();
    const view = snapshotViewFromRows(g.tables);
    const want = worldBalance({
      view,
      reference: dataset,
      membership: worldMembership(view, factories),
      nodes: (g.tables.resource_node ?? []).filter((n) => n.extractor_id !== null),
      inventory: g.tables.inventory_item ?? [],
    });
    expect(strip(got)).toEqual(want);
    expect(got.world.machines).toBeGreaterThan(0);
    expect(Object.keys(got.factories)).toEqual(['a', 'b']);
    const again = await engine.worldBalance(sid, []);
    expect(again.deriveMs).toBeNull();
    expect(again.factories).toEqual({});
    expect(again.unassigned.machines).toBe(again.world.machines);
    expect((await engine.worldBalance('nope', factories)).world.machines).toBe(0);
  });
});

describe('worldBalance on a real save', () => {
  const release = upstreamFixtures().find((f) => f.name === 'Release-032');

  it.skipIf(!release?.present)('Release-032: extractors and generators are netted, and match the rules', async (ctx) => {
    const { engine } = memoryEngine({ devValidate: false, loadImporter: () => import('./importer').then((m) => m.importerDeps) });
    const r = await engine.importSave(null, readFixture(release!).slice(0));
    if (r.status !== 'imported') throw new Error(`import ${r.status}`);
    const sid = r.snapshotId;
    const got = await engine.worldBalance(sid, []);
    const tables = (await engine.snapshotTableRows(sid, ['buildable', 'component', 'edge', 'resource_node', 'inventory_item'])) as {
      buildable: Parameters<typeof snapshotViewFromRows>[0]['buildable'];
      resource_node?: ResourceNodeRow[];
      inventory_item?: InventoryItemRow[];
    };
    const view = snapshotViewFromRows(tables as Parameters<typeof snapshotViewFromRows>[0]);
    const want = worldBalance({ view, reference: dataset, nodes: tables.resource_node, inventory: tables.inventory_item });
    expect(strip(got).world).toEqual(want.world);
    expect(got.world.byCategory.extractor).toBeGreaterThan(0);
    for (const k of Object.keys(got.world.items)) expect(got.names[k]).toBeTruthy();
    for (const src of got.world.sources) expect(got.names[src.id]).toBeTruthy();
    if (got.names.Desc_LiquidOil_C) expect(got.names.Desc_LiquidOil_C).toBe('Oil');
    if (got.names.Desc_Water_C) expect(got.names.Desc_Water_C).toBe('Water');
    expect(got.world.generationMW).toBeGreaterThan(0);
    expect(Object.keys(got.world.items).length).toBeGreaterThan(5);
    await ctx.annotate(
      `${got.world.machines} machines, ${Object.keys(got.world.items).length} items, ${got.world.powerMW.toFixed(0)} MW draw, ${got.world.generationMW.toFixed(0)} MW generation, notes ${JSON.stringify(got.world.notes)}; ${got.ms.toFixed(0)} ms (derive ${got.deriveMs?.toFixed(0)} ms)`,
    );
  }, 120_000);
});
