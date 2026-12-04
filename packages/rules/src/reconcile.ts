import {
  AUDIT_ITEM_TYPES,
  type LinkEndpoint,
  type AuditDetail,
  type AuditItem,
  type AuditItemType,
  type ReconcileDecisionsSlice,
  type ReconcileResult,
} from '@satisfactories/model';
import type { ReferenceDataset } from '@satisfactories/reference';
import { deriveFromView, type Derived } from './derive';
import { cmp, hashParts } from './hash';
import type { LineSuggestion } from './lines';
import { worldMembership, type WorldMembership } from './membership';
import { suggestTransportLinks, type TransportSuggestion } from './transport';
import type { SnapshotView } from './view';

// ---- Phase 3 matching rules (approved; handoff "Core rules"). Exported and tested. -------------

/** A confirmed line matches a suggestion when their Jaccard (overlap / union) is at least this. */
export const MATCH_JACCARD = 0.5;
/** …or when the overlap holds at least this share of the line's surviving members (growth). */
export const MATCH_SURVIVOR_SHARE = 0.5;
/** A split/merge part counts when it holds at least this share (of the line's survivors / of the suggestion). */
export const SPLIT_SHARE = 0.25;
/** Loose unassigned machines within this distance (2D, cm) of each other are one audit item. 64 m. */
export const UNASSIGNED_CLUSTER_CM = 6400;
/** Categories `unassigned_machine` reports (same as Phase 2.2's unassigned tray). */
export const UNASSIGNED_CATEGORIES: ReadonlySet<string> = new Set(['production', 'extractor', 'generator']);

export type ReconcileInput = ReconcileDecisionsSlice & {
  view: SnapshotView;
  reference: ReferenceDataset;
  /** The snapshot's derive, when the caller already has it (the worker caches one per snapshot). */
  derived?: Pick<Derived, 'graph' | 'manifolds' | 'lines' | 'links'> & { transport?: TransportSuggestion[] };
  /** Precomputed membership for these factories (optional, same reason). */
  membership?: WorldMembership;
};

/** A wired suggestion cut to one factory's members. */
type Cut = { fingerprint: string; factory_id: string; recipe_short: string; keys: string[]; keySet: Set<string> };
type Line = ReconcileDecisionsSlice['lines'][number];

/** `a_` + hash(type + factory id + sorted refs): stable while nothing relevant changed. */
export function auditFingerprint(type: AuditItemType, factoryId: string | undefined, refs: readonly string[]): string {
  return `a_${hashParts([type, factoryId ?? '', ...[...refs].sort(cmp)])}`;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * Reconcile confirmed lines, overrides and links against a snapshot (spec §6, §8; handoff Phase 3).
 * Pure and deterministic. It never writes decisions: it returns matches, each line's current
 * members and the open audit items (dismissed ones removed).
 */
export function reconcile(input: ReconcileInput): ReconcileResult {
  const t0 = now();
  const { view, reference } = input;
  const derived = input.derived ?? deriveFromView(view, reference);
  const membership = input.membership ?? worldMembership(view, input.factories);
  const recipeName = (r: string | null) => (r ? (reference.recipes[r]?.displayName ?? r) : 'no recipe');
  const items: AuditItem[] = [];
  const push = (type: AuditItemType, factoryId: string | undefined, refs: string[], message: string, detail?: AuditDetail) => {
    items.push({
      fingerprint: auditFingerprint(type, factoryId, refs),
      world_id: input.world_id,
      ...(factoryId ? { factory_id: factoryId } : {}),
      type,
      refs: [...refs].sort(cmp),
      message,
      ...(detail ? { detail } : {}),
    });
  };

  // ---- suggestions cut per factory ------------------------------------------------------------
  const wired = derived.lines.filter((s) => !s.flags.includes('unwired'));
  const unwired = derived.lines.filter((s) => s.flags.includes('unwired'));
  const cutsByFactory = new Map<string, Cut[]>();
  /** factory → machine key → its cut (a machine is in at most one wired suggestion). */
  const cutOfKey = new Map<string, Map<string, Cut>>();
  for (const s of wired) {
    const parts = new Map<string, string[]>();
    for (const k of s.member_keys) for (const f of membership.owners.get(k) ?? []) {
      const list = parts.get(f);
      if (list) list.push(k);
      else parts.set(f, [k]);
    }
    for (const [f, keys] of parts) {
      const cut: Cut = { fingerprint: s.fingerprint, factory_id: f, recipe_short: s.recipe_short, keys, keySet: new Set(keys) };
      (cutsByFactory.get(f) ?? cutsByFactory.set(f, []).get(f)!).push(cut);
      const idx = cutOfKey.get(f) ?? cutOfKey.set(f, new Map()).get(f)!;
      for (const k of keys) idx.set(k, cut);
    }
  }

  // ---- matching: confirmed (and archived) lines → cuts, per factory, same recipe -----------------
  const lines = [...input.lines].sort((a, b) => cmp(a.id, b.id));
  const factoryMembers = new Map([...membership.members].map(([f, keys]) => [f, new Set(keys)]));
  const survivorsOf = new Map<string, string[]>();
  type Pair = { line: Line; cut: Cut; overlap: number; jaccard: number };
  const overlapsOfLine = new Map<string, Pair[]>();
  const overlapsOfCut = new Map<Cut, Pair[]>();
  const qualifying: Pair[] = [];
  for (const line of lines) {
    const inFactory = factoryMembers.get(line.factory_id) ?? new Set<string>();
    const survivors = line.member_keys.filter((k) => inFactory.has(k));
    survivorsOf.set(line.id, survivors);
    const counts = new Map<Cut, number>();
    const idx = cutOfKey.get(line.factory_id);
    for (const k of new Set(line.member_keys)) {
      const cut = idx?.get(k);
      if (cut && cut.recipe_short === line.recipe_short) counts.set(cut, (counts.get(cut) ?? 0) + 1);
    }
    const lineSize = new Set(line.member_keys).size;
    const pairs: Pair[] = [];
    for (const [cut, overlap] of counts) {
      const pair = { line, cut, overlap, jaccard: overlap / (lineSize + cut.keys.length - overlap) };
      pairs.push(pair);
      (overlapsOfCut.get(cut) ?? overlapsOfCut.set(cut, []).get(cut)!).push(pair);
      if (pair.jaccard >= MATCH_JACCARD || (survivors.length > 0 && overlap >= MATCH_SURVIVOR_SHARE * survivors.length)) {
        qualifying.push(pair);
      }
    }
    overlapsOfLine.set(line.id, pairs);
  }
  // one-to-one, greedily by the highest Jaccard first; ties by suggestion fingerprint, then line id
  qualifying.sort((a, b) => b.jaccard - a.jaccard || cmp(a.cut.fingerprint, b.cut.fingerprint) || cmp(a.line.id, b.line.id));
  const matchOfLine = new Map<string, Cut>();
  const matchedCuts = new Set<Cut>();
  for (const p of qualifying) {
    if (matchOfLine.has(p.line.id) || matchedCuts.has(p.cut)) continue;
    matchOfLine.set(p.line.id, p.cut);
    matchedCuts.add(p.cut);
  }

  // ---- current members: matched suggestion + assign − exclude -----------------------------------
  const assigns = new Map<string, Set<string>>();
  const excludes = new Map<string, Set<string>>();
  for (const o of input.line_overrides) {
    const m = o.kind === 'assign' ? assigns : excludes;
    (m.get(o.line_id) ?? m.set(o.line_id, new Set()).get(o.line_id)!).add(o.machine_key);
  }
  // a machine pinned to a line by hand belongs to that line only, not to every line whose
  // suggestion still holds it (a split pins each part; a merge pins the whole keeper)
  const pinnedTo = new Map<string, Set<string>>();
  for (const [lineId, keys] of assigns) for (const k of keys) (pinnedTo.get(k) ?? pinnedTo.set(k, new Set()).get(k)!).add(lineId);
  const lineMatches: Record<string, string | null> = {};
  const currentLineMembers: Record<string, string[]> = {};
  for (const line of lines) {
    const cut = matchOfLine.get(line.id);
    lineMatches[line.id] = cut?.fingerprint ?? null;
    const keys = new Set((cut?.keys ?? []).filter((k) => !pinnedTo.has(k) || pinnedTo.get(k)!.has(line.id)));
    for (const k of assigns.get(line.id) ?? []) if (view.byKey.has(k)) keys.add(k);
    for (const k of excludes.get(line.id) ?? []) keys.delete(k);
    currentLineMembers[line.id] = [...keys].sort(cmp);
  }

  // ---- line audits (confirmed lines only; archived lines still take their suggestion) ----------
  // Machines pinned by hand don't count toward a split or a merge: the user already decided
  // where they go (their own Split or Merge pins them), so only the loose rest can drift.
  const unpinned = (keys: Iterable<string>) => [...keys].filter((k) => !pinnedTo.has(k));
  const looseOverlap = (p: Pair) => unpinned(new Set(p.line.member_keys)).filter((k) => p.cut.keySet.has(k)).length;
  const covered = new Set<Cut>();
  const confirmedLines = lines.filter((l) => l.status === 'confirmed');
  for (const line of confirmedLines) {
    const survivors = survivorsOf.get(line.id)!;
    if (survivors.length === 0) {
      push('line_empty', line.factory_id, [line.id], `${line.name}: none of its machines are in this save any more`, {
        kind: 'line',
        line_id: line.id,
        recipe_short: line.recipe_short,
        member_keys: [...line.member_keys].sort(cmp),
      });
      continue;
    }
    const looseSurvivors = unpinned(survivors).length;
    const parts = (overlapsOfLine.get(line.id) ?? [])
      .map((p) => ({ p, n: looseOverlap(p) }))
      .filter(({ n }) => n > 0 && n >= SPLIT_SHARE * looseSurvivors)
      .sort((a, b) => b.n - a.n || cmp(a.p.cut.fingerprint, b.p.cut.fingerprint))
      .map(({ p }) => p);
    if (parts.length >= 2) {
      for (const p of parts) covered.add(p.cut);
      const sets = parts.map((p) => [...p.cut.keys].sort(cmp).join(','));
      push(
        'line_split',
        line.factory_id,
        [line.id, ...sets],
        `${line.name} now runs as ${parts.length} separate groups (${parts.map((p) => p.cut.keys.length).join(' + ')} machines)`,
        {
          kind: 'line_split',
          line_id: line.id,
          recipe_short: line.recipe_short,
          parts: parts.map((p) => ({ suggestion_fingerprint: p.cut.fingerprint, member_keys: [...p.cut.keys].sort(cmp) })),
        },
      );
    }
  }
  const confirmedIds = new Set(confirmedLines.map((l) => l.id));
  const lineByIdAll = new Map(lines.map((l) => [l.id, l]));
  for (const [f, cuts] of [...cutsByFactory].sort((a, b) => cmp(a[0], b[0]))) {
    for (const cut of cuts) {
      // a line takes part when a real share of the cut, or of the line itself, is in it, so a
      // big cut that swallowed several small lines is caught too
      const merged = (overlapsOfCut.get(cut) ?? [])
        .filter((p) => {
          if (!confirmedIds.has(p.line.id)) return false;
          const n = looseOverlap(p);
          const lineLoose = unpinned(survivorsOf.get(p.line.id)!).length;
          return n > 0 && (n >= SPLIT_SHARE * cut.keys.length || n >= SPLIT_SHARE * lineLoose);
        })
        .sort((a, b) => cmp(a.line.id, b.line.id));
      if (merged.length >= 2) {
        covered.add(cut);
        const keys = [...cut.keys].sort(cmp);
        const names = merged.map((p) => p.line.name);
        const message =
          merged.length === 2 && names[0] !== names[1]
            ? `${names[0]} and ${names[1]} now run as one line (${keys.length} ${recipeName(cut.recipe_short)} machines)`
            : `${merged.length} ${recipeName(cut.recipe_short)} lines now run as one line (${keys.length} machines)`;
        push(
          'lines_merged',
          f,
          [cut.recipe_short, ...keys, ...merged.map((p) => `line:${p.line.id}`)],
          message,
          {
            kind: 'lines_merged',
            suggestion_fingerprint: cut.fingerprint,
            recipe_short: cut.recipe_short,
            member_keys: keys,
            line_ids: merged.map((p) => p.line.id),
          },
        );
      }
    }
  }
  for (const [f, cuts] of [...cutsByFactory].sort((a, b) => cmp(a[0], b[0]))) {
    for (const cut of cuts) {
      if (matchedCuts.has(cut) || covered.has(cut)) continue;
      // every machine already sits on a line here (pinned by hand), so nothing is new
      if (cut.keys.every((k) => (pinnedTo.get(k)?.size ?? 0) > 0 && [...pinnedTo.get(k)!].some((id) => lineByIdAll.get(id)?.factory_id === f))) continue;
      const keys = [...cut.keys].sort(cmp);
      push(
        'line_unmatched',
        f,
        [cut.recipe_short, ...keys],
        `New line found: ${keys.length} × ${recipeName(cut.recipe_short)}`,
        {
          kind: 'suggestion',
          suggestion_fingerprint: cut.fingerprint,
          recipe_short: cut.recipe_short,
          member_keys: keys,
          same_recipe_line_ids: confirmedLines.filter((l) => l.factory_id === f && l.recipe_short === cut.recipe_short).map((l) => l.id),
        },
      );
    }
  }

  // ---- orphaned overrides (grouped per factory / per line) --------------------------------------
  for (const f of [...input.factories].sort((a, b) => cmp(a.id, b.id))) {
    const missing = [...new Set([...f.include, ...f.exclude])].filter((k) => !view.byKey.has(k)).sort(cmp);
    if (missing.length === 0) continue;
    push('orphaned_override', f.id, ['membership', ...missing], `${missing.length} machine override${missing.length > 1 ? 's' : ''} point at machines no longer in the save`, {
      kind: 'overrides',
      scope: 'membership',
      owner_id: f.id,
      machine_keys: missing,
    });
  }
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const orphanByLine = new Map<string, Set<string>>();
  for (const o of input.line_overrides) {
    if (view.byKey.has(o.machine_key) || !lineById.has(o.line_id)) continue;
    (orphanByLine.get(o.line_id) ?? orphanByLine.set(o.line_id, new Set()).get(o.line_id)!).add(o.machine_key);
  }
  for (const [lineId, set] of [...orphanByLine].sort((a, b) => cmp(a[0], b[0]))) {
    const line = lineById.get(lineId)!;
    const missing = [...set].sort(cmp);
    push('orphaned_override', line.factory_id, [`line:${lineId}`, ...missing], `${line.name}: ${missing.length} machine override${missing.length > 1 ? 's' : ''} point at machines no longer in the save`, {
      kind: 'overrides',
      scope: 'line',
      owner_id: lineId,
      machine_keys: missing,
    });
  }

  // ---- unwired machines inside factories (one item per factory per recipe) -----------------------
  const unwiredGroups = new Map<string, { f: string; recipe: string; keys: string[] }>();
  for (const s of unwired) {
    for (const k of s.member_keys) for (const f of membership.owners.get(k) ?? []) {
      const gk = `${f}\u0001${s.recipe_short}`;
      const g = unwiredGroups.get(gk) ?? unwiredGroups.set(gk, { f, recipe: s.recipe_short, keys: [] }).get(gk)!;
      g.keys.push(k);
    }
  }
  for (const g of [...unwiredGroups.values()].sort((a, b) => cmp(a.f, b.f) || cmp(a.recipe, b.recipe))) {
    const keys = g.keys.sort(cmp);
    push('unwired_machine', g.f, [g.recipe, ...keys], `${keys.length} × ${recipeName(g.recipe)} with no belts or pipes connected`, machinesDetail(keys, g.recipe));
  }

  // ---- unassigned machines (outside every factory), grouped ------------------------------------
  const suggestionOfKey = new Map<string, LineSuggestion>();
  for (const s of wired) for (const k of s.member_keys) suggestionOfKey.set(k, s);
  const bySuggestion = new Map<string, string[]>();
  const loose: { key: string; x: number; y: number }[] = [];
  for (const b of view.buildables) {
    if (!UNASSIGNED_CATEGORIES.has(b.category) || membership.owners.has(b.key)) continue;
    const s = suggestionOfKey.get(b.key);
    if (s) (bySuggestion.get(s.fingerprint) ?? bySuggestion.set(s.fingerprint, []).get(s.fingerprint)!).push(b.key);
    else loose.push({ key: b.key, x: b.x, y: b.y });
  }
  const suggestionByFp = new Map(wired.map((s) => [s.fingerprint, s]));
  for (const [fp, keys] of [...bySuggestion].sort((a, b) => cmp(a[0], b[0]))) {
    const s = suggestionByFp.get(fp)!;
    keys.sort(cmp);
    push('unassigned_machine', undefined, [s.recipe_short, ...keys], `${keys.length} × ${recipeName(s.recipe_short)} outside every factory`, machinesDetail(keys, s.recipe_short));
  }
  for (const cluster of clusters(loose, UNASSIGNED_CLUSTER_CM)) {
    const keys = cluster.sort(cmp);
    const d = machinesDetail(keys, null);
    const what = Object.entries(d.byClass)
      .sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]))
      .slice(0, 3)
      .map(([c, n]) => `${n} × ${buildingName(c)}`)
      .join(', ');
    push('unassigned_machine', undefined, ['cluster', ...keys], `${keys.length} machine${keys.length > 1 ? 's' : ''} outside every factory (${what})`, d);
  }

  // ---- storage between lines with no role -------------------------------------------------------
  const roles = new Set(input.storage_roles.map((r) => r.machine_key));
  const outputsOf = new Map<string, LineSuggestion[]>();
  const inputsOf = new Map<string, LineSuggestion[]>();
  for (const s of wired) {
    for (const m of s.output_manifolds) (outputsOf.get(m) ?? outputsOf.set(m, []).get(m)!).push(s);
    for (const m of s.input_manifolds) (inputsOf.get(m) ?? inputsOf.set(m, []).get(m)!).push(s);
  }
  const linesOfSuggestion = new Map<string, string[]>();
  for (const line of confirmedLines) {
    const cut = matchOfLine.get(line.id);
    if (cut) (linesOfSuggestion.get(cut.fingerprint) ?? linesOfSuggestion.set(cut.fingerprint, []).get(cut.fingerprint)!).push(line.id);
  }
  const storageNodes = [...derived.graph.nodes.values()].filter((n) => n.endpointKind === 'storage').sort((a, b) => cmp(a.key, b.key));
  for (const node of storageNodes) {
    if (roles.has(node.key)) continue;
    const owners = membership.owners.get(node.key);
    if (!owners?.length) continue;
    const ports = derived.manifolds.endpointPorts.get(node.id);
    if (!ports) continue;
    const from = [...ports.inputs, ...ports.unknown].flatMap((m) => outputsOf.get(m) ?? []);
    const to = [...ports.outputs, ...ports.unknown].flatMap((m) => inputsOf.get(m) ?? []);
    if (from.length === 0 || to.length === 0) continue;
    const ids = (list: LineSuggestion[]) => [...new Set(list.flatMap((s) => linesOfSuggestion.get(s.fingerprint) ?? []))].sort(cmp);
    push('ambiguous_storage', owners[0], [node.key], `A storage container sits between ${from[0].recipe_name} and ${to[0].recipe_name}: pass-through or endpoint?`, {
      kind: 'storage',
      machine_key: node.key,
      from_line_ids: ids(from),
      to_line_ids: ids(to),
    });
  }

  // ---- links ----------------------------------------------------------------------------------
  const linkRowKey = (from: string, to: string, item: string) => `${from}\u0001${to}\u0001${item}`;
  const knownLinks = new Set(
    input.links.filter((l) => l.from.kind === 'line' && l.to.kind === 'line').map((l) => linkRowKey(l.from.id, l.to.id, l.item_short)),
  );
  const seenLink = new Set<string>();
  for (const k of derived.links) {
    if (k.medium !== 'belt' && k.medium !== 'pipe') continue;
    for (const a of linesOfSuggestion.get(k.from_line) ?? []) {
      for (const b of linesOfSuggestion.get(k.to_line) ?? []) {
        if (a === b) continue;
        const rk = linkRowKey(a, b, k.item_short);
        if (knownLinks.has(rk) || seenLink.has(rk)) continue;
        seenLink.add(rk);
        const la = lineById.get(a)!;
        const lb = lineById.get(b)!;
        push('link_unconfirmed', la.factory_id, [`from:${a}`, `to:${b}`, k.item_short], `${la.name} feeds ${lb.name} with ${itemName(k.item_short)} by ${k.medium}`, {
          kind: 'link',
          suggestion_fingerprint: k.fingerprint,
          from_line_id: a,
          to_line_id: b,
          item_short: k.item_short,
          medium: k.medium,
        });
      }
    }
  }
  for (const link of [...input.links].sort((a, b) => cmp(a.id, b.id))) {
    if (link.status !== 'confirmed') continue;
    // Phase 3 audits belt and pipe links only; train, truck and drone links are out of its scope
    // (the audit detail can't name their medium), so they are never reported here.
    if (link.medium !== 'belt' && link.medium !== 'pipe') continue;
    const ends = [link.from, link.to].filter((e) => e.kind === 'line');
    let reason: 'line_missing' | 'line_archived' | 'line_empty' | null = null;
    for (const e of ends) {
      const line = lineById.get(e.id);
      const r = !line ? 'line_missing' : line.status === 'archived' ? 'line_archived' : currentLineMembers[e.id].length === 0 ? 'line_empty' : null;
      if (r) {
        reason = r;
        break;
      }
    }
    if (!reason) continue;
    const alive = ends.map((e) => lineById.get(e.id)).find((l) => l && l.status === 'confirmed');
    const name = (id: string) => lineById.get(id)?.name ?? 'a removed line';
    push('link_orphaned', alive?.factory_id, [link.id, reason], `Link ${name(link.from.id)} → ${name(link.to.id)} (${itemName(link.item_short)}) lost a line`, {
      kind: 'link',
      link_id: link.id,
      from_line_id: link.from.id,
      to_line_id: link.to.id,
      item_short: link.item_short,
      medium: link.medium,
      reason,
    });
  }

  // ---- transport links (Phase 4.1) ------------------------------------------------------------
  // Routes run terminal → terminal; a link runs factory → factory. A terminal belongs to the
  // factory that owns it (or its train station); outside every factory it is its own station end.
  type End = LinkEndpoint;
  const transport = derived.transport ?? suggestTransportLinks(view, derived.lines, derived.manifolds, reference);
  const factoryName = new Map(input.factories.map((f) => [f.id, f.name ?? '']));
  const endOf = (terminal: string, station: string): End => {
    const f = membership.owners.get(terminal)?.[0] ?? membership.owners.get(station)?.[0];
    return f ? { kind: 'factory', id: f } : { kind: 'station', id: station };
  };
  const endKey = (e: End) => `${e.kind}:${e.id}`;
  const transportKey = (from: End, to: End, item: string, medium: string) => [endKey(from), endKey(to), item, medium].join('\u0001');
  type Route = { from: End; to: End; from_name: string; to_name: string; item: string; medium: TransportSuggestion['medium']; fps: string[]; terminals: Set<string>; vehicles: Set<string>; rate: number | null };
  const routes = new Map<string, Route>();
  for (const t of transport) {
    const from = endOf(t.from_terminal, t.from_station);
    const to = endOf(t.to_terminal, t.to_station);
    if (endKey(from) === endKey(to)) continue; // inside one factory (or one station): not a link
    const key = transportKey(from, to, t.item_short, t.medium);
    let r = routes.get(key);
    if (!r) {
      const stationLabel = (name: string) => name.replace(/\s+#\d+$/, '');
      const label = (e: End, name: string) => (e.kind === 'factory' ? factoryName.get(e.id) || 'a factory' : stationLabel(name) || `a ${t.medium} station`);
      r = { from, to, from_name: label(from, t.from_name), to_name: label(to, t.to_name), item: t.item_short, medium: t.medium, fps: [], terminals: new Set(), vehicles: new Set(), rate: null };
      routes.set(key, r);
    }
    r.fps.push(t.fingerprint);
    r.terminals.add(t.from_terminal).add(t.to_terminal);
    for (const v of t.vehicle_keys) r.vehicles.add(v);
    if (t.measured_rate !== null) r.rate = (r.rate ?? 0) + t.measured_rate;
  }
  const knownTransport = new Set(
    input.links.filter((l) => l.medium === 'train' || l.medium === 'truck' || l.medium === 'drone').map((l) => transportKey(l.from, l.to, l.item_short, l.medium)),
  );
  const factoryOfEnds = (a: End, b: End) => (a.kind === 'factory' ? a.id : b.kind === 'factory' ? b.id : undefined);
  const byMedium = { train: 'train', truck: 'truck', drone: 'drone' } as const;
  for (const [key, r] of [...routes].sort((a, b) => cmp(a[0], b[0]))) {
    if (knownTransport.has(key)) continue;
    const rate = r.rate !== null ? ` (about ${Math.round(r.rate)}/min)` : '';
    push('transport_link_unconfirmed', factoryOfEnds(r.from, r.to), [`from:${endKey(r.from)}`, `to:${endKey(r.to)}`, r.item, r.medium], `${r.from_name} sends ${itemName(r.item)} to ${r.to_name} by ${byMedium[r.medium]}${rate}`, {
      kind: 'transport_link',
      suggestion_fingerprints: [...r.fps].sort(cmp),
      from: r.from,
      to: r.to,
      from_name: r.from_name,
      to_name: r.to_name,
      item_short: r.item,
      medium: r.medium,
      terminal_keys: [...r.terminals].sort(cmp),
      via_vehicle_key: [...r.vehicles].sort(cmp)[0] ?? null,
      measured_rate: r.rate,
    });
  }
  const factoryIds = new Set(input.factories.map((f) => f.id));
  const stationKeys = new Set(view.transport.stations.map((s) => s.key));
  for (const link of [...input.links].sort((a, b) => cmp(a.id, b.id))) {
    if (link.status !== 'confirmed') continue;
    if (link.medium !== 'train' && link.medium !== 'truck' && link.medium !== 'drone') continue;
    const ends = [link.from, link.to];
    let reason: 'factory_missing' | 'station_missing' | 'route_missing' | null = null;
    if (ends.some((e) => e.kind === 'factory' && !factoryIds.has(e.id))) reason = 'factory_missing';
    else if (ends.some((e) => e.kind === 'station' && !stationKeys.has(e.id))) reason = 'station_missing';
    else if (!routes.has(transportKey(link.from, link.to, link.item_short, link.medium))) reason = 'route_missing';
    if (!reason) continue;
    const name = (e: End) => (e.kind === 'factory' ? factoryName.get(e.id) || (factoryIds.has(e.id) ? 'a factory' : 'a removed factory') : 'a station');
    const what = reason === 'route_missing' ? `no ${link.medium} runs it in this save` : reason === 'factory_missing' ? 'a factory was removed' : 'a station is gone';
    push('transport_link_orphaned', factoryOfEnds(link.from, link.to), [link.id, reason], `${name(link.from)} → ${name(link.to)} (${itemName(link.item_short)} by ${link.medium}): ${what}`, {
      kind: 'transport_link',
      link_id: link.id,
      from: link.from,
      to: link.to,
      from_name: name(link.from),
      to_name: name(link.to),
      item_short: link.item_short,
      medium: link.medium,
      via_vehicle_key: null,
      reason,
    });
  }

  // ---- dismissals, order, stats -----------------------------------------------------------------
  const dismissed = new Set(input.dismissals);
  const order = new Map(AUDIT_ITEM_TYPES.map((t, i) => [t, i]));
  const open = items
    .filter((i) => !dismissed.has(i.fingerprint))
    .sort((a, b) => order.get(a.type)! - order.get(b.type)! || cmp(a.factory_id ?? '￿', b.factory_id ?? '￿') || cmp(a.fingerprint, b.fingerprint));
  const byType = Object.fromEntries(AUDIT_ITEM_TYPES.map((t) => [t, 0])) as Record<AuditItemType, number>;
  for (const i of open) byType[i.type]++;
  const matched = Object.values(lineMatches).filter((m) => m !== null).length;
  return {
    lineMatches,
    currentLineMembers,
    auditItems: open,
    stats: {
      lines: lines.length,
      matched,
      unmatchedLines: lines.length - matched,
      suggestions: wired.length,
      byType,
      dismissed: items.length - open.length,
      ms: now() - t0,
    },
  };

  function machinesDetail(keys: string[], recipe: string | null): Extract<AuditDetail, { kind: 'machines' }> {
    let sx = 0;
    let sy = 0;
    const byClass: Record<string, number> = {};
    for (const k of keys) {
      const b = view.byKey.get(k)!;
      sx += b.x;
      sy += b.y;
      byClass[b.class_short] = (byClass[b.class_short] ?? 0) + 1;
    }
    return { kind: 'machines', member_keys: keys, recipe_short: recipe, center: { x: sx / keys.length, y: sy / keys.length }, byClass };
  }
  function buildingName(c: string) {
    return reference.buildings[c]?.displayName ?? c.replace(/^Build_/, '').replace(/_C$/, '');
  }
  function itemName(i: string) {
    return reference.items[i]?.displayName ?? i;
  }
}

/** Single-linkage clusters of points within `radius` (2D), via a grid. Deterministic output order. */
export function clusters(points: readonly { key: string; x: number; y: number }[], radius: number): string[][] {
  const cell = (v: number) => Math.floor(v / radius);
  const grid = new Map<string, number[]>();
  points.forEach((p, i) => {
    const k = `${cell(p.x)},${cell(p.y)}`;
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
  });
  const parent = points.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const r2 = radius * radius;
  points.forEach((p, i) => {
    const cx = cell(p.x);
    const cy = cell(p.y);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const j of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
        if (j <= i) continue;
        const q = points[j];
        if ((p.x - q.x) ** 2 + (p.y - q.y) ** 2 <= r2) {
          const a = find(i);
          const b = find(j);
          if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
        }
      }
    }
  });
  const groups = new Map<number, string[]>();
  points.forEach((p, i) => {
    const r = find(i);
    (groups.get(r) ?? groups.set(r, []).get(r)!).push(p.key);
  });
  return [...groups.values()].map((g) => g.sort(cmp)).sort((a, b) => cmp(a[0], b[0]));
}
