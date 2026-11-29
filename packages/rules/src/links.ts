import type { BuildableRow } from '@satisfactories/model';
import type { ReferenceDataset } from '@satisfactories/reference';
import { cmp, hashParts } from './hash';
import type { LineSuggestion } from './lines';
import type { ManifoldMedium, ManifoldSet } from './manifolds';
import { lineRates } from './rates';

export type LinkSuggestion = {
  /** `k_` + hash of (from line fingerprint, to line fingerprint, item). */
  fingerprint: string;
  /** Line fingerprints. */
  from_line: string;
  to_line: string;
  item_short: string;
  medium: ManifoldMedium;
  /** The manifolds that carry it (A's output manifolds that are also B's inputs), sorted. */
  via_manifolds: string[];
  /** What line A makes of the item per minute (its whole output, not split across consumers). */
  source_rate: number;
  /** What line B consumes of it per minute. */
  demand_rate: number;
};

/**
 * Belt/pipe links inside one snapshot (handoff §4): line A's output manifold is one of line B's
 * input manifolds, and the item is something A's recipe makes that B's recipe consumes. One
 * suggestion per (A, B, item). Trains, trucks and drones are out of scope, and a storage
 * container in between ends the walk (the line gets `storage_in_path` instead).
 */
export function suggestLineLinks(
  lines: readonly LineSuggestion[],
  manifolds: ManifoldSet,
  reference: ReferenceDataset,
  view?: { byKey: ReadonlyMap<string, BuildableRow> },
): LinkSuggestion[] {
  const consumersOf = new Map<string, LineSuggestion[]>();
  for (const line of lines) {
    for (const m of line.input_manifolds) {
      let list = consumersOf.get(m);
      if (!list) consumersOf.set(m, (list = []));
      list.push(line);
    }
  }
  const ratesCache = new Map<string, ReturnType<typeof lineRates>>();
  const ratesOf = (line: LineSuggestion) => {
    if (!view) return null;
    let r = ratesCache.get(line.fingerprint);
    if (!r) ratesCache.set(line.fingerprint, (r = lineRates(line, view, reference)));
    return r;
  };

  const links: LinkSuggestion[] = [];
  for (const a of lines) {
    const recipeA = reference.recipes[a.recipe_short];
    if (!recipeA) continue;
    const made = new Set(recipeA.products.map((p) => p.item));
    const pairs = new Map<string, { b: LineSuggestion; via: Set<string> }>();
    for (const m of a.output_manifolds) {
      for (const b of consumersOf.get(m) ?? []) {
        if (b.fingerprint === a.fingerprint) continue;
        let p = pairs.get(b.fingerprint);
        if (!p) pairs.set(b.fingerprint, (p = { b, via: new Set() }));
        p.via.add(m);
      }
    }
    for (const { b, via } of pairs.values()) {
      const recipeB = reference.recipes[b.recipe_short];
      if (!recipeB) continue;
      const items = [...new Set(recipeB.ingredients.map((i) => i.item))].filter((i) => made.has(i)).sort(cmp);
      const viaSorted = [...via].sort(cmp);
      const media = new Set(viaSorted.map((id) => manifolds.byId.get(id)?.medium ?? 'mixed'));
      for (const item of items) {
        links.push({
          fingerprint: `k_${hashParts([a.fingerprint, b.fingerprint, item])}`,
          from_line: a.fingerprint,
          to_line: b.fingerprint,
          item_short: item,
          medium: media.size === 1 ? [...media][0] : 'mixed',
          via_manifolds: viaSorted,
          source_rate: ratesOf(a)?.products[item] ?? 0,
          demand_rate: ratesOf(b)?.ingredients[item] ?? 0,
        });
      }
    }
  }
  links.sort((x, y) => cmp(x.from_line, y.from_line) || cmp(x.to_line, y.to_line) || cmp(x.item_short, y.item_short));
  return links;
}
