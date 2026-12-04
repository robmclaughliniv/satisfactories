/**
 * sources/world-resource-nodes-rockfactory.json → data/world-nodes.json (compact rows, sorted by id).
 * Run: pnpm --filter @satisfactories/reference build:world-nodes
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Same as WORLD_NODE_CLASSES in src/worldNodes.ts (that module imports the file this script writes).
const WORLD_NODE_CLASSES: Record<string, 'node' | 'well' | 'core' | 'geyser'> = {
  BP_ResourceNode_C: 'node',
  BP_FrackingSatellite_C: 'well',
  BP_FrackingCore_C: 'core',
  BP_ResourceNodeGeyser_C: 'geyser',
};

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
type Src = { id: string; resource: string; purity: string; classPath: string; x: number; y: number; z: number };
const src = JSON.parse(readFileSync(path.join(pkg, 'sources/world-resource-nodes-rockfactory.json'), 'utf8')) as Src[];

const rows = src
  .filter((n) => WORLD_NODE_CLASSES[n.classPath]) // drops the one portable-miner deposit
  .map((n) => {
    const kind = WORLD_NODE_CLASSES[n.classPath];
    // Cores carry the well's resource; the source's "normal" purity for them is a placeholder.
    const purity = kind === 'core' ? null : n.purity;
    if (purity !== null && !['impure', 'normal', 'pure'].includes(purity)) throw new Error(`${n.id}: purity ${purity}`);
    return [n.id, kind, n.resource, purity, Math.round(n.x), Math.round(n.y), Math.round(n.z)] as const;
  })
  .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

const body = rows.map((r) => `    ${JSON.stringify(r)}`).join(',\n');
writeFileSync(
  path.join(pkg, 'data/world-nodes.json'),
  `{\n  "source": "rockfactory/satisfactory-logistics src/recipes/WorldResourceNodes.json (MIT); see sources/README.md",\n  "columns": ["id", "kind", "resource", "purity", "x", "y", "z"],\n  "nodes": [\n${body}\n  ]\n}\n`,
);
console.log(`${rows.length} rows`);
