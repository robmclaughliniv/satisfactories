// Rob, Dec 5: one item's balance in an imported factory, for the right sidebar's lists, the
// Favorites cards and the resource detail panel. Gross output and use come from the save's
// configured rates; imports and exports from the links that cross the factory's edge
// (`saveTransfers.ts`). Pure.
import type { SaveBalance } from '@satisfactories/snapshot-store';
import type { SaveLineRow } from './lineTable';
import type { Transfer } from './saveTransfers';

type BalanceGroup = SaveBalance['world'];

const EPS = 0.001;

/** Something here that makes or uses an item: a production line, or extractors / generators / a recipe without a line. */
export type ItemParty = {
  key: string;
  name: string;
  kind: 'line' | 'extractor' | 'generator' | 'recipe';
  /** Items per minute at configured rates. */
  rate: number;
  machines: number;
  /** The line row's key (line id or suggestion fingerprint), for jumping to it; null otherwise. */
  lineKey: string | null;
  /** A suggested line (found in the save, not confirmed). */
  suggested: boolean;
};

export type SaveItemBalance = {
  cls: string;
  item: string;
  /** Gross output here, per minute. */
  produced: number;
  /** Used here, per minute. */
  consumed: number;
  /** produced − consumed: what this factory has spare (> 0) or must get from elsewhere (< 0). */
  net: number;
  imports: Transfer[];
  exports: Transfer[];
  makers: ItemParty[];
  users: ItemParty[];
};

export type SaveFactoryItems = {
  byCls: Record<string, SaveItemBalance>;
  /** Item name → class (favorites are stored by name). */
  clsByName: Record<string, string>;
  /** produced > 0, biggest first. */
  produced: SaveItemBalance[];
  /** net < 0, biggest shortfall first. */
  deficit: SaveItemBalance[];
  /** net > 0, biggest first. */
  surplus: SaveItemBalance[];
};

export function saveFactoryItems(input: {
  group: BalanceGroup;
  names: Readonly<Record<string, string>>;
  transfers: { imports: readonly Transfer[]; exports: readonly Transfer[] };
  /** The factory's line rows (confirmed and suggested); null while lines are read. */
  rows: readonly SaveLineRow[] | null;
  /** Display name for an item class the balance doesn't name (an item only a link carries). */
  itemName?: (cls: string) => string;
}): SaveFactoryItems {
  const { group, names, transfers, rows } = input;
  const nameOf = (cls: string) => names[cls] ?? input.itemName?.(cls) ?? cls;
  const byCls: Record<string, SaveItemBalance> = {};
  const get = (cls: string) =>
    (byCls[cls] ??= { cls, item: nameOf(cls), produced: 0, consumed: 0, net: 0, imports: [], exports: [], makers: [], users: [] });

  for (const [cls, flow] of Object.entries(group.items)) {
    const e = get(cls);
    e.produced = flow.produced;
    e.consumed = flow.consumed;
    e.net = flow.produced - flow.consumed;
  }
  for (const t of transfers.imports) get(t.item_short).imports.push(t);
  for (const t of transfers.exports) get(t.item_short).exports.push(t);

  if (rows) {
    for (const r of rows) {
      const base = { key: r.key, name: r.name, kind: 'line' as const, machines: r.keys.length, lineKey: r.key, suggested: r.kind !== 'confirmed' };
      for (const [cls, rate] of r.totals.products) if (rate > EPS) get(cls).makers.push({ ...base, rate });
      for (const [cls, rate] of r.totals.ingredients) if (rate > EPS) get(cls).users.push({ ...base, rate });
    }
  }
  // Extractors and generators are never lines; recipes are covered by lines when there are any.
  // What the lines don't account for (unwired machines, lines not read yet) shows by recipe.
  for (const s of group.sources) {
    if (s.rate <= EPS) continue;
    const e = get(s.item);
    const list = s.dir === 'out' ? e.makers : e.users;
    if (s.kind === 'recipe' && rows) {
      const covered = list.filter((p) => p.kind === 'line').reduce((a, p) => a + p.rate, 0);
      const total = group.sources.filter((x) => x.kind === 'recipe' && x.item === s.item && x.dir === s.dir).reduce((a, x) => a + x.rate, 0);
      if (covered >= total - 0.01) continue;
      // Only the first recipe source adds the remainder, so it isn't counted twice.
      if (list.some((p) => p.kind === 'recipe')) continue;
      list.push({ key: `rest:${s.item}:${s.dir}`, name: 'Machines not in a line', kind: 'recipe', rate: total - covered, machines: 0, lineKey: null, suggested: false });
      continue;
    }
    list.push({ key: `${s.kind}:${s.id}:${s.dir}`, name: nameOf(s.id), kind: s.kind, rate: s.rate, machines: s.machines, lineKey: null, suggested: false });
  }
  for (const e of Object.values(byCls)) {
    e.makers.sort((a, b) => b.rate - a.rate || a.name.localeCompare(b.name));
    e.users.sort((a, b) => b.rate - a.rate || a.name.localeCompare(b.name));
  }

  const all = Object.values(byCls);
  const clsByName: Record<string, string> = {};
  for (const e of all) clsByName[e.item] ??= e.cls;
  return {
    byCls,
    clsByName,
    produced: all.filter((e) => e.produced > EPS).sort((a, b) => b.produced - a.produced || a.item.localeCompare(b.item)),
    deficit: all.filter((e) => e.net < -EPS).sort((a, b) => a.net - b.net || a.item.localeCompare(b.item)),
    surplus: all.filter((e) => e.net > EPS).sort((a, b) => b.net - a.net || a.item.localeCompare(b.item)),
  };
}

/** Plain words for how an item's deficit or surplus is covered by links, for a row's subtitle. */
export function coverage(e: SaveItemBalance): string | null {
  if (e.net < -EPS) {
    if (e.imports.length === 0) return 'No known source';
    return e.imports.some((t) => t.status === 'confirmed') ? countWord(e.imports.length, 'import') : countWord(e.imports.length, 'suggested import');
  }
  if (e.net > EPS) {
    if (e.exports.length === 0) return 'Not sent anywhere';
    return e.exports.some((t) => t.status === 'confirmed') ? countWord(e.exports.length, 'export') : countWord(e.exports.length, 'suggested export');
  }
  return null;
}

export const countWord = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
