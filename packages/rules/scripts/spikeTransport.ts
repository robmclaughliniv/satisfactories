// Spike round 3: dump transport-related objects from a save (Node only, not shipped).
// Usage: pnpm --filter @satisfactories/rules spike:transport <file.sav> <out.json>
import { readFileSync, writeFileSync } from 'node:fs';
import { savReader } from '@satisfactories/sav-parser';

const path = process.argv[2];
const out = process.argv[3];
const bytes = readFileSync(path);
const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
const header = savReader.readHeader(buffer);
const raw: any = await savReader.parseSave(buffer);
const objs: any[] = [];
for (const lvl of Object.values(raw.save.levels) as any[]) for (const o of lvl.objects) objs.push(o);
const counts = new Map<string, number>();
for (const o of objs) { const c = String(o.typePath).split('.').pop()!; counts.set(c, (counts.get(c) ?? 0) + 1); }
const re = /Train|Station|Drone|Truck|Tractor|Explorer|Vehicle|Docking|Railroad|Locomotive|Wagon|Freight|TimeTable|Hyper|Path|Rail|Cyber/i;
const interesting = [...counts].filter(([c]) => re.test(c)).sort();
const byClass = new Map<string, any[]>();
for (const o of objs) { const c = String(o.typePath).split('.').pop()!; if (re.test(c)) { (byClass.get(c) ?? byClass.set(c, []).get(c)!).push(o); } }
const strip = (v: any, d = 0): any => {
  if (d > 9) return '…';
  if (Array.isArray(v)) return v.length > 12 ? [...v.slice(0, 12).map((x) => strip(x, d + 1)), `…+${v.length - 12}`] : v.map((x) => strip(x, d + 1));
  if (v && typeof v === 'object') { const r: any = {}; for (const [k, x] of Object.entries(v)) { if (k === 'propertyTagType' || k === 'rawBytes' && Array.isArray(x) && !x.length) continue; r[k] = strip(x, d + 1); } return r; }
  return v;
};
const sample: any = {};
for (const [c, list] of byClass) sample[c] = list.slice(0, 2).map((o) => ({ instanceName: o.instanceName, parentObjectName: o.parentObjectName, components: (o.components ?? []).map((x: any) => x.pathName).slice(0, 20), properties: strip(o.properties), trailing: o.trailingData?.length, specialProperties: strip(o.specialProperties) }));
writeFileSync(out, JSON.stringify({ header: { saveVersion: header.saveVersion, buildVersion: header.buildVersion, session: header.sessionName }, counts: Object.fromEntries(interesting), sample }, null, 1));
console.log(header.saveVersion, header.buildVersion, interesting.length, 'classes');
