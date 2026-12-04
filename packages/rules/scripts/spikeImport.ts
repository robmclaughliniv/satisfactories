// Spike round 3: run the real importer and dump the transport tables (Node only, not shipped).
// Usage: pnpm --filter @satisfactories/rules spike:import <file.sav> <out.json>
import { writeFileSync } from 'node:fs';
import { importSaveFile } from '../src/test/importSave';
const s = await importSaveFile(process.argv[2]);
const t: any = s.tables;
const out: any = { meta: t.snapshot, counts: {} };
for (const k of ['station', 'platform', 'vehicle', 'timetable_stop', 'drone_route', 'vehicle_route_station', 'map_marker']) { out.counts[k] = t[k]?.length; out[k] = t[k]; }
const stationKeys = new Set([...t.buildable.filter((b: any) => b.category === 'station').map((b: any) => b.id)]);
out.stationBuildables = t.buildable.filter((b: any) => b.category === 'station').map((b: any) => ({ id: b.id, key: b.key, cls: b.class_short, x: b.x, y: b.y, z: b.z }));
out.stationInventory = t.inventory_item.filter((i: any) => stationKeys.has(i.buildable_id));
writeFileSync(process.argv[3], JSON.stringify(out, null, 1));
console.log(out.counts, Object.keys(t), t.snapshot?.[0]?.missing_paths ?? '');
