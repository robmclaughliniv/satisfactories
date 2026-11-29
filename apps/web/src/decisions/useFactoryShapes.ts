// Phase 2.2: the decisions-only factory fields for one world, live. Polygons, floor settings and
// membership overrides live in decisions rows (never in the v10 world), so the map and the
// factory screen read them here, re-reading only when a commit touched this world.
import { useMemo, useSyncExternalStore } from 'react';
import type { FactoryRow, MembershipOverrideRow } from '@satisfactories/model';
import type { FactoryShapeInput, FloorSettingsInput, WorldPointCm } from '@satisfactories/snapshot-store';
import { decisionsVersion, getDecisions, subscribeDecisions } from './runtime';

export type FactoryShapeState = {
  id: string;
  polygon: WorldPointCm[] | null;
  floorSettings: FloorSettingsInput;
  include: string[];
  exclude: string[];
};

export type WorldShapes = {
  /** Every factory row of the world, in row order (with or without a shape). */
  factories: FactoryShapeState[];
  byId: Record<string, FactoryShapeState>;
  /** What the worker's membership methods take. */
  inputs: FactoryShapeInput[];
};

const EMPTY: WorldShapes = { factories: [], byId: {}, inputs: [] };

/** Pure, for tests: the world's shape state from its decisions rows. */
export function shapesFromRows(factories: readonly FactoryRow[], overrides: readonly MembershipOverrideRow[]): WorldShapes {
  const byId: Record<string, FactoryShapeState> = {};
  const list: FactoryShapeState[] = [];
  for (const f of factories) {
    const s: FactoryShapeState = {
      id: f.id,
      polygon: f.polygon ? f.polygon.map((p) => ({ x: p.x, y: p.y })) : null,
      floorSettings: f.floor_settings as FloorSettingsInput,
      include: [],
      exclude: [],
    };
    byId[f.id] = s;
    list.push(s);
  }
  for (const o of overrides) {
    const s = byId[o.factory_id];
    if (!s) continue;
    (o.kind === 'include' ? s.include : s.exclude).push(o.machine_key);
  }
  for (const s of list) {
    s.include.sort();
    s.exclude.sort();
  }
  return { factories: list, byId, inputs: list.map((s) => ({ id: s.id, polygon: s.polygon, include: s.include, exclude: s.exclude })) };
}

function readWorld(worldId: string): WorldShapes {
  let repo;
  try {
    repo = getDecisions().repo;
  } catch {
    return EMPTY;
  }
  if (!repo.loaded) return EMPTY;
  const w = repo.current().worlds.find((d) => d.world?.id === worldId);
  return w ? shapesFromRows(w.factories, w.membership_overrides) : EMPTY;
}

/** The world's factory shapes and overrides, updated after every local commit to it. */
export function useFactoryShapes(worldId: string | null | undefined): WorldShapes {
  const version = useSyncExternalStore(subscribeDecisions, () => (worldId ? decisionsVersion(worldId) : ''));
  return useMemo(() => (worldId ? readWorld(worldId) : EMPTY), [worldId, version]);
}
