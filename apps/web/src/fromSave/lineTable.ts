// Rob, Dec 5: an imported factory's lines in the original production lines view. This turns the
// factory's line state (confirmed lines, open suggestions, links) into that view's shape:
// categories, each a table of lines with building, machine count, rate and power, and for each line
// what feeds it and what it feeds. Pure: no React, no worker, no writes.
import type { FactoryLine, FactoryLines, FactoryMachineRate, MemberMachine } from '@satisfactories/snapshot-store';
import { lineNotes, lineTotals, type FactoryLineState, type LineTotals, type LineView, type LinkView } from './lineState';

/** Building display name → the category a line goes in when it has no label of its own. */
const BUILDING_CATEGORY: Record<string, string> = {
  Smelter: 'Smelting',
  Foundry: 'Smelting',
  Refinery: 'Refining',
  Blender: 'Blending',
  Packager: 'Packaging',
  Constructor: 'Constructors',
  Assembler: 'Assemblers',
  Manufacturer: 'Manufacturers',
  'Particle Accelerator': 'Particle accelerators',
  Converter: 'Converters',
  'Quantum Encoder': 'Quantum encoders',
};
/** Production order, roughly raw → finished. */
const CATEGORY_ORDER = ['Smelting', 'Refining', 'Blending', 'Packaging', 'Constructors', 'Assemblers', 'Manufacturers', 'Particle accelerators', 'Converters', 'Quantum encoders'];

export type SaveLineConnection = {
  key: string;
  item_short: string;
  medium: 'belt' | 'pipe' | 'mixed';
  /** Items/min the link can carry (the smaller of supply and demand), or null when unknown. */
  rate: number | null;
  /** The line at the other end. */
  other: string;
  /** That line's row key (`SaveLineRow.key`), to jump to it. */
  otherKey: string;
  /**
   * suggested / confirmed / rejected: a link between two confirmed lines (`link` is set).
   * unconfirmed: the save shows the belt or pipe, but a line at one end isn't confirmed yet.
   */
  status: 'suggested' | 'confirmed' | 'rejected' | 'unconfirmed';
  link: LinkView | null;
};

export type SaveLineRow = {
  /** Line id (confirmed) or suggestion fingerprint. */
  key: string;
  kind: 'confirmed' | 'suggested' | 'unwired';
  name: string;
  recipe_short: string;
  recipeName: string;
  machineClass: string;
  /** Building display name. */
  building: string;
  /** The row's machines (a confirmed line's current members; a suggestion's members no confirmed line holds). */
  keys: string[];
  totals: LineTotals;
  /** Main product (item class), or null. */
  primary: string | null;
  /** Subtitle notes for a confirmed line (split, merged, picked by hand). */
  notes: ReturnType<typeof lineNotes>;
  view: LineView | null;
  suggestion: FactoryLine | null;
  fedBy: SaveLineConnection[];
  feeds: SaveLineConnection[];
};

export type SaveLineCategory = {
  label: string;
  /** A label the user gave (a confirmed line's section label), not one picked by building. */
  custom: boolean;
  rows: SaveLineRow[];
  machines: number;
  powerMW: number;
};

export type SaveLineTable = {
  categories: SaveLineCategory[];
  confirmed: number;
  suggested: number;
  machines: number;
  /** Links between confirmed lines waiting for a confirm or reject. */
  linksToReview: number;
};

export type SaveLineNames = {
  building: (classShort: string) => string;
  recipe: (recipeShort: string) => string | null;
  item: (itemClass: string) => string;
};

const norm = (s: string) => s.trim().toLowerCase();

/** A section label the user chose; the default (the recipe's name) and '' mean "group by building". */
export function customLabel(label: string, recipeNames: (string | null | undefined)[]): string | null {
  const l = label.trim();
  if (!l) return null;
  if (recipeNames.some((n) => n && norm(n) === norm(l))) return null;
  return l;
}

export function buildingCategory(building: string): string {
  return BUILDING_CATEGORY[building] ?? (building || 'Other');
}

/** A building's place in production order (Smelting 0 … unknown last), for raw → finished sorts. */
export function buildingStage(building: string): number {
  const i = CATEGORY_ORDER.indexOf(buildingCategory(building));
  return i < 0 ? CATEGORY_ORDER.length : i;
}

/**
 * The line's main product: the one named like the recipe ("Rubber" over Heavy Oil Residue at the
 * same rate), else the one made fastest.
 */
function primaryOf(totals: LineTotals, recipeName: string, item: (cls: string) => string): string | null {
  const want = norm(recipeName.replace(/^Alternate:\s*/i, ''));
  return totals.products.find(([i]) => norm(item(i)) === want)?.[0] ?? totals.products[0]?.[0] ?? null;
}

function emptyTotals(): LineTotals {
  return { products: [], ingredients: [], powerMW: 0, unknown: 0, clocks: [] };
}

/** Totals from the members' rates, or the suggestion's figures when rates aren't there. */
function totalsFor(keys: readonly string[], rates: Record<string, FactoryMachineRate> | undefined, s: FactoryLine | null): LineTotals {
  if (rates) return lineTotals(keys, rates);
  if (!s) return { ...emptyTotals(), unknown: keys.length };
  return { ...emptyTotals(), products: Object.entries(s.products).sort((a, b) => b[1] - a[1]), powerMW: s.powerMW };
}

export function saveLineTable(input: {
  state: FactoryLineState;
  lines: FactoryLines | null;
  rates?: Record<string, FactoryMachineRate>;
  machines: Record<string, MemberMachine>;
  names: SaveLineNames;
}): SaveLineTable {
  const { state, lines, rates, machines, names } = input;
  const wired = lines?.lines ?? [];
  const byFp = new Map<string, FactoryLine>(wired.map((s) => [s.fingerprint, s]));
  const owned = new Set<string>();
  for (const v of state.confirmed) for (const k of v.current) owned.add(k);

  const classOf = (keys: readonly string[], fallback: string) => {
    for (const k of keys) {
      const c = machines[k]?.class_short ?? rates?.[k]?.class_short;
      if (c) return c;
    }
    return fallback;
  };

  const rows: SaveLineRow[] = [];
  const rowByFp = new Map<string, SaveLineRow>();
  const rowByLine = new Map<string, SaveLineRow>();

  for (const v of state.confirmed) {
    const s = v.matched ? (byFp.get(v.matched) ?? null) : null;
    const cls = classOf(v.current, s?.machine_class ?? '');
    const totals = totalsFor(v.current, rates, s);
    const recipeName = names.recipe(v.line.recipe_short) ?? s?.recipe_name ?? v.line.recipe_short;
    const row: SaveLineRow = {
      key: v.line.id,
      kind: 'confirmed',
      name: v.line.name,
      recipe_short: v.line.recipe_short,
      recipeName,
      machineClass: cls,
      building: cls ? names.building(cls) : '',
      keys: v.current,
      totals,
      primary: primaryOf(totals, recipeName, names.item),
      notes: lineNotes(v),
      view: v,
      suggestion: s,
      fedBy: [],
      feeds: [],
    };
    rows.push(row);
    rowByLine.set(v.line.id, row);
    if (v.matched) rowByFp.set(v.matched, row);
  }

  const addSuggestion = (s: FactoryLine, kind: 'suggested' | 'unwired') => {
    const keys = s.member_keys.filter((k) => !owned.has(k));
    if (keys.length === 0) return;
    const totals = totalsFor(keys, rates, keys.length === s.member_keys.length ? s : null);
    const row: SaveLineRow = {
      key: s.fingerprint,
      kind,
      name: s.recipe_name,
      recipe_short: s.recipe_short,
      recipeName: s.recipe_name,
      machineClass: s.machine_class,
      building: names.building(s.machine_class),
      keys,
      totals,
      primary: primaryOf(totals, s.recipe_name, names.item),
      notes: [],
      view: null,
      suggestion: s,
      fedBy: [],
      feeds: [],
    };
    rows.push(row);
    rowByFp.set(s.fingerprint, row);
  };
  for (const s of state.open) addSuggestion(s, 'suggested');
  for (const s of lines?.unwired ?? []) addSuggestion(s, 'unwired');

  // Links between two confirmed lines: the line state's (with their confirm / reject status).
  const seen = new Set<string>();
  for (const k of state.links) {
    const from = rowByLine.get(k.from.line.id);
    const to = rowByLine.get(k.to.line.id);
    if (!from || !to) continue;
    const rate = k.suggestion ? Math.min(k.suggestion.source_rate, k.suggestion.demand_rate) : null;
    const base = { key: k.key, item_short: k.item_short, medium: k.medium, rate, status: k.status, link: k };
    from.feeds.push({ ...base, other: to.name, otherKey: to.key });
    to.fedBy.push({ ...base, other: from.name, otherKey: from.key });
    if (k.suggestion) seen.add(k.suggestion.fingerprint);
  }
  // The save's other belts and pipes between this factory's lines (one end not confirmed yet).
  for (const k of lines?.links ?? []) {
    if (seen.has(k.fingerprint)) continue;
    const from = rowByFp.get(k.from_line);
    const to = rowByFp.get(k.to_line);
    if (!from || !to || from === to) continue;
    if (from.kind === 'confirmed' && to.kind === 'confirmed') continue; // a link the line state dropped (rejected pair, mixed medium)
    const base = { key: k.fingerprint, item_short: k.item_short, medium: k.medium, rate: Math.min(k.source_rate, k.demand_rate), status: 'unconfirmed' as const, link: null };
    from.feeds.push({ ...base, other: to.name, otherKey: to.key });
    to.fedBy.push({ ...base, other: from.name, otherKey: from.key });
  }

  // Categories: a confirmed line's own section label, else the building's group.
  const groups = new Map<string, SaveLineCategory>();
  for (const row of rows) {
    const own = row.view ? customLabel(row.view.line.section_label, [row.recipeName, row.suggestion?.recipe_name, names.recipe(row.recipe_short)]) : null;
    const label = own ?? buildingCategory(row.building);
    const key = `${own ? 'c' : 'b'}\u0001${label}`;
    const g = groups.get(key) ?? groups.set(key, { label, custom: !!own, rows: [], machines: 0, powerMW: 0 }).get(key)!;
    g.rows.push(row);
    g.machines += row.keys.length;
    g.powerMW += row.totals.powerMW;
  }
  const kindOrder = { confirmed: 0, suggested: 1, unwired: 2 } as const;
  const product = (r: SaveLineRow) => (r.primary ? names.item(r.primary) : r.recipeName);
  for (const g of groups.values()) {
    g.rows.sort(
      (a, b) =>
        product(a).localeCompare(product(b)) ||
        kindOrder[a.kind] - kindOrder[b.kind] ||
        b.keys.length - a.keys.length ||
        a.name.localeCompare(b.name) ||
        (a.key < b.key ? -1 : 1),
    );
  }
  const rank = (g: SaveLineCategory) => {
    if (g.custom) return -1;
    const i = CATEGORY_ORDER.indexOf(g.label);
    return i < 0 ? CATEGORY_ORDER.length : i;
  };
  const categories = [...groups.values()].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));

  return {
    categories,
    confirmed: state.confirmed.length,
    suggested: rows.filter((r) => r.kind !== 'confirmed').length,
    machines: rows.reduce((n, r) => n + r.keys.length, 0),
    linksToReview: state.links.filter((k) => k.status === 'suggested').length,
  };
}
