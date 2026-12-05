// Rob, Dec 5: an imported factory's imports and exports, from what the save and the decisions
// know about links that cross its edge. Pure: no React, no worker, no writes.
//
// Sources, strongest first:
// - confirmed link rows: train, truck and drone links between factories (or a station outside
//   every factory), and belt or pipe links between confirmed lines in two different factories;
// - the review tray's suggestions: `transport_link_unconfirmed` (a route the save shows that nobody
//   confirmed yet) and `link_unconfirmed` between lines of two different factories.
// A transfer's item rate is only known where the user set one. Drones carry a measured rate, but for
// the whole route (every item it carries), so it is kept apart as `routeRate`.
import type { AuditItem, LineRow, LinkRow } from '@satisfactories/model';

export type TransferMedium = LinkRow['medium'];

export type Transfer = {
  /** Stable key: link id, or the audit item's fingerprint. */
  key: string;
  dir: 'import' | 'export';
  item_short: string;
  medium: TransferMedium;
  status: 'confirmed' | 'suggested';
  /** The factory at the other end, or null for a station outside every factory. */
  partnerFactoryId: string | null;
  partnerName: string;
  /** Lines at each end, for belt and pipe links (null for train, truck and drone links). */
  localLineId: string | null;
  partnerLineId: string | null;
  /** This item's rate per minute when known (set by hand on a confirmed link), else null. */
  rate: number | null;
  /** A drone route's measured items per minute, all items together, else null. */
  routeRate?: number | null;
};

type End = LinkRow['from'];

const TRANSPORT = new Set<TransferMedium>(['train', 'truck', 'drone']);

/**
 * This factory's imports and exports. `lines` are the world's line rows (to place a line end in its
 * factory); `audit` the world's open audit items (all factories, so a route into this factory that
 * another factory's tray lists still counts).
 */
export function factoryTransfers(input: {
  factoryId: string;
  links: readonly LinkRow[];
  lines: readonly LineRow[];
  audit: readonly AuditItem[];
  factoryNames: Readonly<Record<string, string>>;
}): { imports: Transfer[]; exports: Transfer[] } {
  const { factoryId, links, lines, audit, factoryNames } = input;
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const factoryOf = (e: End): string | null => (e.kind === 'factory' ? e.id : e.kind === 'line' ? (lineById.get(e.id)?.factory_id ?? null) : null);
  const factoryLabel = (id: string | null, fallback: string) => (id ? factoryNames[id] || 'another factory' : fallback);
  const out: Transfer[] = [];
  const seen = new Set<string>();
  // One per (direction, item, medium, partner): a route the save shows twice counts once.
  const dedupe = (t: Transfer) => [t.dir, t.item_short, t.medium, t.partnerFactoryId ?? `station:${t.partnerName}`, t.localLineId ?? '', t.partnerLineId ?? ''].join('\u0001');
  const add = (t: Transfer) => {
    const k = dedupe(t);
    if (seen.has(k)) return;
    seen.add(k);
    out.push(t);
  };

  const place = (from: End, to: End) => {
    const a = factoryOf(from);
    const b = factoryOf(to);
    if (a === b) return null; // inside one factory, or between two places outside it
    if (a === factoryId) return { dir: 'export' as const, local: from, partner: to, partnerFactoryId: b };
    if (b === factoryId) return { dir: 'import' as const, local: to, partner: from, partnerFactoryId: a };
    return null;
  };
  const stationLabel = (medium: TransferMedium) => `a ${medium} station`;

  for (const l of links) {
    if (l.status !== 'confirmed') continue;
    const p = place(l.from, l.to);
    if (!p) continue;
    add({
      key: l.id,
      dir: p.dir,
      item_short: l.item_short,
      medium: l.medium,
      status: 'confirmed',
      partnerFactoryId: p.partnerFactoryId,
      partnerName: factoryLabel(p.partnerFactoryId, stationLabel(l.medium)),
      localLineId: p.local.kind === 'line' ? p.local.id : null,
      partnerLineId: p.partner.kind === 'line' ? p.partner.id : null,
      rate: l.rate_override ?? null,
    });
  }

  for (const i of audit) {
    const d = i.detail;
    if (i.type === 'transport_link_unconfirmed' && d?.kind === 'transport_link' && TRANSPORT.has(d.medium)) {
      const p = place(d.from, d.to);
      if (!p) continue;
      add({
        key: i.fingerprint,
        dir: p.dir,
        item_short: d.item_short,
        medium: d.medium,
        status: 'suggested',
        partnerFactoryId: p.partnerFactoryId,
        partnerName: p.partnerFactoryId ? factoryLabel(p.partnerFactoryId, '') : (p.dir === 'import' ? d.from_name : d.to_name) || stationLabel(d.medium),
        localLineId: null,
        partnerLineId: null,
        rate: null,
        routeRate: d.measured_rate ?? null,
      });
    } else if (i.type === 'link_unconfirmed' && d?.kind === 'link' && !d.link_id) {
      const p = place({ kind: 'line', id: d.from_line_id }, { kind: 'line', id: d.to_line_id });
      if (!p) continue;
      add({
        key: i.fingerprint,
        dir: p.dir,
        item_short: d.item_short,
        medium: d.medium,
        status: 'suggested',
        partnerFactoryId: p.partnerFactoryId,
        partnerName: factoryLabel(p.partnerFactoryId, 'another factory'),
        localLineId: p.local.id,
        partnerLineId: p.partner.id,
        rate: null,
      });
    }
  }

  const order = (a: Transfer, b: Transfer) =>
    (a.status === b.status ? 0 : a.status === 'confirmed' ? -1 : 1) || a.partnerName.localeCompare(b.partnerName) || a.item_short.localeCompare(b.item_short);
  return { imports: out.filter((t) => t.dir === 'import').sort(order), exports: out.filter((t) => t.dir === 'export').sort(order) };
}

export type TransferGroup = {
  item_short: string;
  dir: 'import' | 'export';
  legs: Transfer[];
  /** Sum of the legs' known rates, or null when no leg has one. */
  knownRate: number | null;
  /** True when every leg's rate is known. */
  allKnown: boolean;
};

/** Transfers grouped by item, in first-seen order. */
export function groupTransfers(list: readonly Transfer[]): TransferGroup[] {
  const by = new Map<string, TransferGroup>();
  for (const t of list) {
    let g = by.get(t.item_short);
    if (!g) {
      g = { item_short: t.item_short, dir: t.dir, legs: [], knownRate: null, allKnown: true };
      by.set(t.item_short, g);
    }
    g.legs.push(t);
    if (t.rate !== null) g.knownRate = (g.knownRate ?? 0) + t.rate;
    else g.allKnown = false;
  }
  return [...by.values()];
}

const MEDIUM_WORD: Record<TransferMedium, string> = { belt: 'belt', pipe: 'pipe', train: 'train', truck: 'truck', drone: 'drone' };
/** "by belt", "by train". */
export const byMedium = (m: TransferMedium) => `by ${MEDIUM_WORD[m]}`;
