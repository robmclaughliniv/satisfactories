import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mapNetworks, type SaveLike, type SaveObjectLike } from '@satisfactories/importer';
import { savReader } from '@satisfactories/sav-parser';
import { describe, expect, it } from 'vitest';
import { fixturesDir } from './paths';

// Network shapes on Release-032 (transport-map-layers-plan.md §1): 93 + 7 track pieces (~4.7 km),
// 34 tubes (~2.9 km), one saved truck path of 11 points, 195 belt pieces and 212 power lines, 22 of
// which run straight up (tower to platform) and so draw nothing. Skips when the save isn't fetched.
const file = join(fixturesDir(), 'Release-032.sav');

describe.skipIf(!existsSync(file))('networks on Release-032', () => {
  it('reads every rail piece, tube, truck path, belt and power line', async () => {
    const b = readFileSync(file);
    const { save } = await savReader.parseSave(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    const objects: SaveObjectLike[] = [];
    for (const level of Object.values((save as SaveLike).levels)) for (const o of level.objects) objects.push(o);
    const byName = new Map(objects.map((o) => [o.instanceName, o]));

    const { paths, skipped } = mapNetworks(objects, byName);
    const of = (k: string) => paths.filter((p) => p.kind === k);
    const km = (k: string) => of(k).reduce((s, p) => s + p.length_m, 0) / 1000;

    expect(skipped).toEqual({ rail: 0, hypertube: 0, truck: 0, belt: 0, pipe: 0, power: 0 });
    expect(of('belt')).toHaveLength(195);
    expect(of('power')).toHaveLength(190);
    expect(new Set(of('belt').map((p) => p.name))).toEqual(new Set(['Mk1', 'Mk2', 'Mk4', 'Mk5', 'Mk6']));
    expect(of('rail')).toHaveLength(100);
    expect(of('hypertube')).toHaveLength(34);
    expect(km('rail')).toBeGreaterThan(4.5);
    expect(km('rail')).toBeLessThan(5.2);
    expect(km('hypertube')).toBeGreaterThan(2.7);
    expect(km('hypertube')).toBeLessThan(3.3);
    const trucks = of('truck');
    expect(trucks).toHaveLength(1);
    expect(trucks[0].name).toBe('Path1');
    expect(trucks[0].coords.length / 2).toBeGreaterThanOrEqual(10); // 11 points; neighbours under 1 m apart merge
    console.log(`rail ${km('rail')} km, tubes ${km('hypertube')} km, points ${paths.reduce((s, p) => s + p.coords.length / 2, 0)}`);
  }, 60_000);
});
