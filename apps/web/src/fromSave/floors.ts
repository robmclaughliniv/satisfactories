// Rob, Dec 5: floors for the factory screen (production lines by floor, and the Floor viewer).
// One shared answer to "which floor is this machine on", so the lines table and the viewer agree.
//
// The source is the worker's `factoryFloors` (Phase 2.2): auto mode clusters foundation heights
// inside the factory's outline, manual mode slices by the factory's base and floor height. When
// that finds no floor (no outline, or no foundations inside it) we fall back to clustering the
// machines' own heights, so a factory still reads as Floor 1, Floor 2… instead of one "no floor"
// pile. Pure: no React, no worker.
import type { FactoryFloors } from '@satisfactories/snapshot-store';

/** Anything with a height in cm (a `MemberMachine` works). */
export type HasZ = { z?: number | null };

/** Machine heights this close (cm) or closer share a floor in the fallback. 4 m, one foundation. */
export const FALLBACK_GAP_CM = 400;

export type FloorBand = {
  /** 0 = lowest. Shown as `Floor ${index + 1}`. */
  index: number;
  label: string;
  /** Floor height in cm (the floor's foundation height, or its lowest machine in the fallback). */
  zCm: number;
  minZCm: number;
  maxZCm: number;
  /** Machines on this floor. */
  machines: number;
};

export type FloorAssignment = {
  /** Where the floors came from: the factory's floor settings, or the machines' heights. */
  source: 'auto' | 'manual' | 'machines';
  floors: FloorBand[];
  /** Machine key → floor index, or null when no floor fits. */
  floorOf: Record<string, number | null>;
};

export const floorLabel = (index: number) => `Floor ${index + 1}`;

/** Floors from the machines' own heights: sort, split wherever the gap is over `gapCm`. */
export function floorsFromHeights(members: readonly string[], machines: Record<string, HasZ | undefined>, gapCm = FALLBACK_GAP_CM): FloorAssignment {
  const zs = members
    .map((k) => ({ k, z: Number(machines[k]?.z ?? NaN) }))
    .filter((m) => Number.isFinite(m.z))
    .sort((a, b) => a.z - b.z);
  const floors: FloorBand[] = [];
  const floorOf: Record<string, number | null> = {};
  for (const k of members) floorOf[k] = null;
  let prev = -Infinity;
  for (const { k, z } of zs) {
    if (floors.length === 0 || z - prev > gapCm) floors.push({ index: floors.length, label: floorLabel(floors.length), zCm: z, minZCm: z, maxZCm: z, machines: 0 });
    const f = floors[floors.length - 1];
    f.maxZCm = z;
    f.machines++;
    floorOf[k] = f.index;
    prev = z;
  }
  return { source: 'machines', floors, floorOf };
}

/**
 * Every member's floor. Uses the factory's floors when any member lands on one; otherwise the
 * machines' heights. `members` defaults to the keys `factoryFloors` was asked about.
 */
export function assignFloors(floors: FactoryFloors | null | undefined, machines: Record<string, HasZ | undefined>, members?: readonly string[]): FloorAssignment {
  const keys = members ?? Object.keys(floors?.floorByKey ?? {});
  const placed = floors ? keys.some((k) => floors.floorByKey[k] !== null && floors.floorByKey[k] !== undefined) : false;
  if (!floors || floors.floors.length === 0 || !placed) return floorsFromHeights(keys, machines);
  const floorOf: Record<string, number | null> = {};
  for (const k of keys) floorOf[k] = floors.floorByKey[k] ?? null;
  return {
    source: floors.mode,
    floors: floors.floors.map((f) => ({ index: f.index, label: floorLabel(f.index), zCm: f.zCm, minZCm: f.minZCm, maxZCm: f.maxZCm, machines: f.machines })),
    floorOf,
  };
}

/** A group of machines' floor: the one most of them are on (ties go to the lower floor), or null. */
export function majorityFloor(keys: readonly string[], floorOf: Record<string, number | null>): number | null {
  const n = new Map<number, number>();
  for (const k of keys) {
    const f = floorOf[k];
    if (f !== null && f !== undefined) n.set(f, (n.get(f) ?? 0) + 1);
  }
  let best: number | null = null;
  let bestN = 0;
  for (const [f, c] of n) if (c > bestN || (c === bestN && best !== null && f < best)) [best, bestN] = [f, c];
  return best;
}
