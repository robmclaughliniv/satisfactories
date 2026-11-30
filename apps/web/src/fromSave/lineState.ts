// Phase 3 track 1b: pure helpers behind the factory's line management. They put the factory's
// confirmed lines (decisions) next to the save's line suggestions (worker) and work out which
// suggestion each line holds, its current members, the links between confirmed lines and the
// storage roles. No React, no worker.
//
// Matching: track 2 passes the worker's `reconcile` result (`reconciled`). Until then, and as a
// fallback, `matchLines` applies the same approved rules to the factory's suggestions here.
import type { LineOverrideRow, LineRow, LinkRow, StorageRoleRow } from '@satisfactories/model';
import type { FactoryLine, FactoryLineLink, FactoryLines, FactoryStorage } from '@satisfactories/snapshot-store';

/** Same values as `@satisfactories/rules` (MATCH_JACCARD, MATCH_SURVIVOR_SHARE). */
const MATCH_JACCARD = 0.5;
const MATCH_SURVIVOR_SHARE = 0.5;

export type LineView = {
  line: LineRow;
  /** The suggestion this line holds (fingerprint), or null. */
  matched: string | null;
  /** Matched suggestion's members + assign − exclude, sorted. */
  current: string[];
  /** Centroid of the matched suggestion here, game cm (null without one). */
  center: { x: number; y: number } | null;
  /** Keys added / removed by hand on this line. */
  assigned: string[];
  excluded: string[];
};

export type LinkView = {
  /** Suggestion fingerprint (`k_…`), or the link row's id when the save no longer suggests it. */
  key: string;
  suggestion: FactoryLineLink | null;
  from: LineView;
  to: LineView;
  item_short: string;
  medium: 'belt' | 'pipe';
  /** suggested = no row yet; confirmed / rejected = the row's status. */
  status: 'suggested' | 'confirmed' | 'rejected';
  link_id: string | null;
};

export type StorageView = FactoryStorage & {
  role: StorageRoleRow['role'] | null;
  fromLines: LineView[];
  toLines: LineView[];
};

export type FactoryLineState = {
  confirmed: LineView[];
  archived: LineView[];
  /** Wired suggestions no line holds, biggest first (what "Confirm line" is offered on). */
  open: FactoryLine[];
  /** Suggestion fingerprint → the line holding it. */
  heldBy: Record<string, LineView>;
  links: LinkView[];
  storage: StorageView[];
};

/** Highlight key for a confirmed line (suggestions use their fingerprint). */
export const lineHighlightKey = (lineId: string) => `line:${lineId}`;
export const lineIdOfHighlight = (key: string | null) => (key?.startsWith('line:') ? key.slice(5) : null);

/** The split being set up: the line, and the machines moved to part B (the rest are part A). */
export type SplitDraft = { lineId: string; b: string[] };

/** Shift-click / popup on a machine during a split: move it between part A and part B. */
export function toggleSplitPart(d: SplitDraft, key: string, toB?: boolean): SplitDraft {
  const inB = d.b.includes(key);
  const want = toB ?? !inB;
  if (want === inB) return d;
  return { lineId: d.lineId, b: want ? [...d.b, key] : d.b.filter((k) => k !== key) };
}

export type Reconciled = { lineMatches: Record<string, string | null>; currentLineMembers: Record<string, string[]> };

/**
 * One-to-one, per recipe: a line matches a suggestion when Jaccard ≥ 0.5 or the overlap holds at
 * least half of the line's surviving members; highest Jaccard first, ties by fingerprint.
 */
export function matchLines(lines: readonly LineRow[], suggestions: readonly FactoryLine[], factoryMembers: ReadonlySet<string>): Record<string, string | null> {
  type Pair = { line: string; fp: string; jaccard: number };
  const pairs: Pair[] = [];
  const ofKey = new Map<string, FactoryLine>();
  for (const s of suggestions) for (const k of s.member_keys) ofKey.set(k, s);
  for (const l of lines) {
    const keys = new Set(l.member_keys);
    const survivors = [...keys].filter((k) => factoryMembers.has(k)).length;
    const counts = new Map<FactoryLine, number>();
    for (const k of keys) {
      const s = ofKey.get(k);
      if (s && s.recipe_short === l.recipe_short) counts.set(s, (counts.get(s) ?? 0) + 1);
    }
    for (const [s, overlap] of counts) {
      const jaccard = overlap / (keys.size + s.member_keys.length - overlap);
      if (jaccard >= MATCH_JACCARD || (survivors > 0 && overlap >= MATCH_SURVIVOR_SHARE * survivors)) pairs.push({ line: l.id, fp: s.fingerprint, jaccard });
    }
  }
  pairs.sort((a, b) => b.jaccard - a.jaccard || (a.fp < b.fp ? -1 : a.fp > b.fp ? 1 : 0) || (a.line < b.line ? -1 : 1));
  const out: Record<string, string | null> = Object.fromEntries(lines.map((l) => [l.id, null]));
  const used = new Set<string>();
  for (const p of pairs) {
    if (out[p.line] !== null || used.has(p.fp)) continue;
    out[p.line] = p.fp;
    used.add(p.fp);
  }
  return out;
}

export function factoryLineState(input: {
  factoryId: string;
  factoryMembers: readonly string[];
  lines: readonly LineRow[];
  overrides: readonly LineOverrideRow[];
  links: readonly LinkRow[];
  storageRoles: readonly StorageRoleRow[];
  suggestions: FactoryLines | null;
  reconciled?: Reconciled | null;
}): FactoryLineState {
  const mine = input.lines.filter((l) => l.factory_id === input.factoryId).sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
  const wired = input.suggestions?.lines ?? [];
  const byFp = new Map(wired.map((s) => [s.fingerprint, s]));
  const members = new Set(input.factoryMembers);
  const matches = input.reconciled?.lineMatches ?? matchLines(mine, wired, members);
  const views: LineView[] = mine.map((line) => {
    const assigned = input.overrides.filter((o) => o.line_id === line.id && o.kind === 'assign').map((o) => o.machine_key);
    const excluded = input.overrides.filter((o) => o.line_id === line.id && o.kind === 'exclude').map((o) => o.machine_key);
    const fp = matches[line.id] ?? null;
    const s = fp ? byFp.get(fp) : undefined;
    let current = input.reconciled?.currentLineMembers[line.id];
    if (!current) {
      const set = new Set(s?.member_keys ?? []);
      for (const k of assigned) set.add(k);
      for (const k of excluded) set.delete(k);
      current = [...set].sort();
    }
    return { line, matched: fp, current, center: s?.center ?? null, assigned: assigned.sort(), excluded: excluded.sort() };
  });
  const heldBy: Record<string, LineView> = {};
  for (const v of views) if (v.matched) heldBy[v.matched] = v;
  const confirmed = views.filter((v) => v.line.status === 'confirmed');
  const archived = views.filter((v) => v.line.status === 'archived');
  const open = wired.filter((s) => !heldBy[s.fingerprint]);

  // links between two confirmed lines: the save's suggestions, plus rows it no longer suggests
  const lineView = new Map(confirmed.map((v) => [v.line.id, v]));
  const rowKey = (from: string, to: string, item: string) => `${from}\u0001${to}\u0001${item}`;
  const rows = new Map<string, LinkRow>();
  for (const r of input.links) if (r.from.kind === 'line' && r.to.kind === 'line') rows.set(rowKey(r.from.id, r.to.id, r.item_short), r);
  const links: LinkView[] = [];
  const seen = new Set<string>();
  for (const k of input.suggestions?.links ?? []) {
    if (k.medium === 'mixed') continue;
    const from = heldBy[k.from_line];
    const to = heldBy[k.to_line];
    if (!from || !to || from === to || from.line.status !== 'confirmed' || to.line.status !== 'confirmed') continue;
    const rk = rowKey(from.line.id, to.line.id, k.item_short);
    if (seen.has(rk)) continue;
    seen.add(rk);
    const row = rows.get(rk);
    links.push({ key: k.fingerprint, suggestion: k, from, to, item_short: k.item_short, medium: k.medium, status: row ? row.status : 'suggested', link_id: row?.id ?? null });
  }
  for (const [rk, row] of rows) {
    if (seen.has(rk) || row.status !== 'confirmed') continue;
    const from = lineView.get(row.from.id);
    const to = lineView.get(row.to.id);
    if (!from || !to) continue;
    links.push({ key: row.id, suggestion: null, from, to, item_short: row.item_short, medium: row.medium === 'pipe' ? 'pipe' : 'belt', status: 'confirmed', link_id: row.id });
  }
  const statusOrder = { suggested: 0, confirmed: 1, rejected: 2 } as const;
  links.sort((a, b) => statusOrder[a.status] - statusOrder[b.status] || a.from.line.name.localeCompare(b.from.line.name) || a.item_short.localeCompare(b.item_short));

  const roles = new Map(input.storageRoles.map((r) => [r.machine_key, r.role]));
  const storage: StorageView[] = (input.suggestions?.storage ?? []).map((st) => ({
    ...st,
    role: roles.get(st.key) ?? null,
    fromLines: st.from_lines.map((fp) => heldBy[fp]).filter((v): v is LineView => !!v),
    toLines: st.to_lines.map((fp) => heldBy[fp]).filter((v): v is LineView => !!v),
  }));

  return { confirmed, archived, open, heldBy, links, storage };
}

/** Lines that can merge with `line`: confirmed, same factory, same recipe, not itself. */
export function mergeCandidates(state: FactoryLineState, line: LineRow): LineView[] {
  return state.confirmed.filter((v) => v.line.id !== line.id && v.line.recipe_short === line.recipe_short);
}

/** Why a split can't go ahead, or null. Both parts non-empty, disjoint, and from the line's members. */
export function splitProblem(current: readonly string[], a: readonly string[], b: readonly string[]): string | null {
  if (a.length === 0 || b.length === 0) return 'Put at least one machine in each part.';
  const all = new Set(current);
  const setA = new Set(a);
  if (b.some((k) => setA.has(k))) return 'A machine is in both parts.';
  if ([...a, ...b].some((k) => !all.has(k))) return 'A machine is not in this line.';
  return null;
}

/** The default name and section label for a confirmed suggestion (handoff: the recipe's display name). */
export function confirmDefaults(s: Pick<FactoryLine, 'recipe_name'>): { name: string; section_label: string } {
  return { name: s.recipe_name, section_label: s.recipe_name };
}

/** `confirmLine`'s payload for a suggestion. */
export function confirmPayload(factoryId: string, s: FactoryLine, name: string, sectionLabel: string) {
  return {
    factory_id: factoryId,
    suggestion_fingerprint: s.fingerprint,
    name: name.trim() || s.recipe_name,
    section_label: sectionLabel.trim(),
    member_keys: [...s.member_keys],
    signature: { recipe_short: s.recipe_short, input_endpoints: [...s.input_manifolds], output_endpoints: [...s.output_manifolds] },
  };
}

/**
 * The line overrides a split writes so each part keeps its own machines. A split inside one
 * manifold leaves both parts on the same suggestion, and matching is one-to-one, so current
 * members (matched suggestion + assign − exclude) would give one part everything and the other
 * nothing. Each part assigns its own machines and excludes the other's, whichever part matches.
 */
export function splitPins(idA: string, keysA: readonly string[], idB: string, keysB: readonly string[]): { line_id: string; machine_key: string; kind: 'assign' | 'exclude' }[] {
  const pin = (line_id: string, own: readonly string[], other: readonly string[]) => [
    ...own.map((machine_key) => ({ line_id, machine_key, kind: 'assign' as const })),
    ...other.map((machine_key) => ({ line_id, machine_key, kind: 'exclude' as const })),
  ];
  return [...pin(idA, keysA, keysB), ...pin(idB, keysB, keysA)];
}
