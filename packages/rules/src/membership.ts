import { cmp } from './hash';
import { bboxOf, MEMBER_CATEGORIES, pointInPolygon, type Bbox, type Point } from './polygon';
import type { SnapshotView } from './view';

/** One factory as membership needs it (decisions `factory.polygon` plus `membership_override`). */
export type MembershipFactory = {
  id: string;
  polygon: readonly Point[] | null;
  include: readonly string[];
  exclude: readonly string[];
};

export type WorldMembership = {
  /** Factory id → member keys, sorted. Contested machines are in each owner's list. */
  members: Map<string, string[]>;
  /** Machine key → owning factory ids, sorted. Only machines with at least one owner. */
  owners: Map<string, string[]>;
};

/**
 * Who owns every member-category machine, with the same precedence as `snapshot-store`'s
 * `factoryMembership` (Phase 2.2): a factory that excludes a machine never owns it; factories that
 * include it own it; when none does, the factories whose polygon contains it do. Pure.
 */
export function worldMembership(view: Pick<SnapshotView, 'buildables' | 'byKey'>, factories: readonly MembershipFactory[]): WorldMembership {
  const prepared = factories.map((f) => {
    const polygon = f.polygon && f.polygon.length >= 3 ? f.polygon : null;
    return {
      id: f.id,
      polygon,
      box: polygon ? bboxOf(polygon) : (null as Bbox | null),
      include: new Set(f.include),
      exclude: new Set(f.exclude),
    };
  });
  const sortedIds = [...prepared].sort((a, b) => cmp(a.id, b.id));
  const owners = new Map<string, string[]>();
  const members = new Map<string, string[]>(factories.map((f) => [f.id, []]));
  const consider = (key: string, x: number, y: number) => {
    const includers: string[] = [];
    const containers: string[] = [];
    for (const f of sortedIds) {
      if (f.exclude.has(key)) continue;
      if (f.include.has(key)) includers.push(f.id);
      else if (f.polygon && f.box && x >= f.box.minX && x <= f.box.maxX && y >= f.box.minY && y <= f.box.maxY) {
        if (pointInPolygon({ x, y }, f.polygon)) containers.push(f.id);
      }
    }
    const own = includers.length > 0 ? includers : containers;
    if (own.length === 0) return;
    owners.set(key, own);
    for (const id of own) members.get(id)!.push(key);
  };
  const includedAnywhere = new Set(prepared.flatMap((f) => [...f.include]));
  for (const b of view.buildables) {
    if (MEMBER_CATEGORIES.has(b.category) || includedAnywhere.has(b.key)) consider(b.key, b.x, b.y);
  }
  for (const list of members.values()) list.sort(cmp);
  return { members, owners };
}
