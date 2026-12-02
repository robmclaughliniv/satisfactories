// Roadmap 4.2: the save's configured item nets (snapshot worker `worldBalance`) in the shapes the
// Resources screen, the map panel and the factory balance already draw. Pure, and free of
// reference data (the worker sends item and recipe names), so the map's startup bundle can use it.
import type { SaveBalance } from '@satisfactories/snapshot-store';
import type { RollupEntry } from '../state/derive';

/** Producer / consumer id for machines no factory owns (never a real factory id). */
export const UNASSIGNED_ID = '';
export const UNASSIGNED_NAME = 'Not in a factory';
export const UNASSIGNED_COLOR = '#6B7280';

type BalanceGroup = SaveBalance['world'];
type FactoryRef = { id: string; name: string; color: string };

const EPS = 0.001;

const blank = (): RollupEntry => ({ produced: 0, consumed: 0, producers: [], consumers: [], recipes: [] });

/**
 * The Resources screen's per-item rollup from the save: world totals, each factory's share (and
 * the machines no factory owns), and production by recipe or extractor / generator per factory.
 * Contested machines count in each owning factory, so factory shares can add up to more than the
 * world total; the world total counts each machine once.
 */
export function saveRollup(b: SaveBalance, factories: readonly FactoryRef[]): Record<string, RollupEntry> {
  const per: Record<string, RollupEntry> = {};
  const nameOf = (cls: string) => b.names[cls] ?? cls;
  for (const [cls, flow] of Object.entries(b.world.items)) {
    const e = (per[nameOf(cls)] ??= blank());
    e.produced += flow.produced;
    e.consumed += flow.consumed;
  }
  const groups: [FactoryRef, BalanceGroup][] = factories.flatMap((f): [FactoryRef, BalanceGroup][] => (b.factories[f.id] ? [[f, b.factories[f.id]]] : []));
  groups.push([{ id: UNASSIGNED_ID, name: UNASSIGNED_NAME, color: UNASSIGNED_COLOR }, b.unassigned]);
  for (const [f, g] of groups) {
    for (const [cls, flow] of Object.entries(g.items)) {
      const e = (per[nameOf(cls)] ??= blank());
      if (flow.produced > EPS) e.producers.push({ id: f.id, name: f.name, color: f.color, rate: flow.produced });
      if (flow.consumed > EPS) e.consumers.push({ id: f.id, name: f.name, color: f.color, rate: flow.consumed });
    }
    for (const s of g.sources) {
      if (s.dir !== 'out' || s.rate <= EPS) continue;
      const e = (per[nameOf(s.item)] ??= blank());
      e.recipes.push({ factoryId: f.id, recipeId: s.id, name: nameOf(s.id), rate: s.rate });
    }
  }
  for (const e of Object.values(per)) {
    e.producers.sort((x, y) => y.rate - x.rate);
    e.consumers.sort((x, y) => y.rate - x.rate);
  }
  return per;
}

export type ItemNet = { cls: string; item: string; produced: number; consumed: number; net: number };

/** One group's items by planner name, with net = produced − consumed, largest flow first. */
export function groupNets(g: BalanceGroup, names: Record<string, string>): ItemNet[] {
  return Object.entries(g.items)
    .map(([cls, f]) => ({ cls, item: names[cls] ?? cls, produced: f.produced, consumed: f.consumed, net: f.produced - f.consumed }))
    .sort((a, b) => Math.max(b.produced, b.consumed) - Math.max(a.produced, a.consumed) || a.item.localeCompare(b.item));
}

/**
 * A factory's balance in the factory panel's terms: what it makes (produced > 0), what must come
 * from elsewhere (net < 0, "needs") and what it has spare (net > 0, "spare"). Transport isn't
 * modelled yet, so these are nets, not known imports and exports.
 */
export function factoryBalance(g: BalanceGroup, names: Record<string, string>) {
  const nets = groupNets(g, names);
  return {
    produced: nets.filter((n) => n.produced > EPS).sort((a, b) => b.produced - a.produced || a.item.localeCompare(b.item)),
    needs: nets.filter((n) => n.net < -EPS).sort((a, b) => a.net - b.net || a.item.localeCompare(b.item)),
    spare: nets.filter((n) => n.net > EPS).sort((a, b) => b.net - a.net || a.item.localeCompare(b.item)),
  };
}

/** The map panel's world totals: power draw, machines, generation, and the largest nets. */
export function worldSummary(b: SaveBalance, top = 3) {
  const nets = groupNets(b.world, b.names);
  return {
    powerMW: b.world.powerMW,
    powerUnknown: b.world.powerUnknown,
    generationMW: b.world.generationMW,
    machines: b.world.machines,
    surplus: nets.filter((n) => n.net > EPS).sort((a, b) => b.net - a.net).slice(0, top),
    deficit: nets.filter((n) => n.net < -EPS).sort((a, b) => a.net - b.net).slice(0, top),
  };
}

/** Plain-words notes for a group ("3 miners at assumed normal purity"), for a footnote. */
export function balanceNotes(g: BalanceGroup): string[] {
  const n = g.notes;
  const out: string[] = [];
  const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  if (n.purity_assumed) out.push(`${plural(n.purity_assumed, 'extractor')} at normal purity (the save didn't say)`);
  if (n.resource_unknown) out.push(`${plural(n.resource_unknown, 'extractor')} with no known resource`);
  if (n.fuel_unknown) out.push(`${plural(n.fuel_unknown, 'generator')} with an empty fuel slot`);
  if (g.powerUnknown) out.push(`${plural(g.powerUnknown, 'machine')} with unknown power draw, left out of the total`);
  if (n.rate_unknown) out.push(`${plural(n.rate_unknown, 'machine')} with no known rate`);
  if (n.no_recipe) out.push(`${plural(n.no_recipe, 'machine')} with no recipe set`);
  if (n.recipe_unknown) out.push(`${plural(n.recipe_unknown, 'machine')} with an unknown recipe`);
  if (n.contested) out.push(`${plural(n.contested, 'machine')} shared with another factory`);
  if (g.sinks) out.push(`${plural(g.sinks, 'AWESOME Sink')} not counted (they take whatever reaches them)`);
  return out;
}

/**
 * Each factory's net for one item (and the unowned machines'), the section's polarity first: the
 * map panel's expanded surplus / deficit row. Shares can overlap where factories share machines.
 */
export function itemFactoryNetsFromSave(b: SaveBalance, cls: string, mode: 'surplus' | 'deficit', factories: readonly FactoryRef[]) {
  const rows: { id: string; name: string; color: string; net: number }[] = [];
  const add = (f: FactoryRef, g: BalanceGroup | undefined) => {
    const flow = g?.items[cls];
    const net = flow ? flow.produced - flow.consumed : 0;
    if (Math.abs(net) > EPS) rows.push({ id: f.id, name: f.name, color: f.color, net });
  };
  for (const f of factories) add(f, b.factories[f.id]);
  add({ id: UNASSIGNED_ID, name: UNASSIGNED_NAME, color: UNASSIGNED_COLOR }, b.unassigned);
  rows.sort((a, c) => {
    const am = mode === 'surplus' ? a.net > 0 : a.net < 0;
    const cm = mode === 'surplus' ? c.net > 0 : c.net < 0;
    if (am !== cm) return am ? -1 : 1;
    return mode === 'surplus' ? c.net - a.net : a.net - c.net;
  });
  return rows;
}
