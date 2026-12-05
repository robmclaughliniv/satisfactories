import { MEMBER_CATEGORIES } from '@satisfactories/rules';
import {
  TABLE_BUILDABLE,
  TABLE_EDGE,
  TABLE_FOUNDATION_TILE,
  TABLE_NETWORK_PATH,
  TABLE_SNAPSHOT,
  type BuildableRow,
  type EdgeRow,
  type FoundationTileRow,
  type InventoryItemRow,
  type ResourceNodeRow,
  type SnapshotRow,
} from '@satisfactories/model';
import { FOUNDATION_TILE_CM, fromSqlRow, quoteIdent, tableColumns } from '../columns';
import type { Db } from '../sqlite';
import type { MemberRow } from '../membership';
import type { BBox, BuildableCategory, BuildablePoint, CategoryCounts, FloorPlanPath, DroneLink, HeavyNetworkKind, NetworkData, NetworkPathPoint, NetworkStop, ResourceNodePoint } from '../types';

/** Keys per `IN (...)` list. Well under the bound-parameter limit, and small enough to keep plans index-driven. */
export const KEY_CHUNK = 500;

function placeholders(n: number): string {
  return Array.from({ length: n }, () => '?').join(', ');
}

function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function select<T>(db: Db, table: string, sql: string, bind: unknown[]): T[] {
  const rows = db.selectObjects(sql, bind as never) as Record<string, unknown>[];
  return rows.map((r) => fromSqlRow<T>(table, r));
}

export function getSnapshotByStatus(db: Db, status: SnapshotRow['status']): SnapshotRow | null {
  const rows = select<SnapshotRow>(
    db,
    TABLE_SNAPSHOT,
    `SELECT * FROM ${TABLE_SNAPSHOT} WHERE status = ? ORDER BY imported_at DESC LIMIT 1`,
    [status],
  );
  return rows[0] ?? null;
}

export function listSnapshots(db: Db): SnapshotRow[] {
  return select<SnapshotRow>(db, TABLE_SNAPSHOT, `SELECT * FROM ${TABLE_SNAPSHOT} ORDER BY imported_at`, []);
}

export function countByCategory(db: Db, snapshotId: string): CategoryCounts {
  const rows = db.selectObjects(
    `SELECT category, count(*) AS n FROM ${TABLE_BUILDABLE} WHERE snapshot_id = ? GROUP BY category`,
    [snapshotId],
  ) as Array<{ category: BuildableCategory; n: number }>;
  const out: CategoryCounts = {};
  for (const r of rows) out[r.category] = Number(r.n);
  return out;
}

function normBox(b: BBox): BBox {
  return {
    minX: Math.min(b.minX, b.maxX),
    maxX: Math.max(b.minX, b.maxX),
    minY: Math.min(b.minY, b.maxY),
    maxY: Math.max(b.minY, b.maxY),
  };
}

/**
 * Buildables whose (x, y) is inside `bbox` (inclusive), optionally limited to `categories`.
 * Every buildable is in `buildable_rtree`, so this is always an R*Tree lookup; the category
 * filter is applied to the joined row. With no `categories`, all categories are returned.
 */
export function buildablesInBBox(
  db: Db,
  snapshotId: string,
  bbox: BBox,
  categories?: readonly BuildableCategory[],
): BuildableRow[] {
  const b = normBox(bbox);
  const wanted = categories && categories.length > 0 ? [...new Set(categories)] : null;
  const catFilter = wanted ? ` AND b.category IN (${placeholders(wanted.length)})` : '';
  // CROSS JOIN pins the R*Tree as the outer loop. The R*Tree stores 32-bit floats rounded
  // outward, so it is only a prefilter: recheck the exact coordinates on the row.
  return select<BuildableRow>(
    db,
    TABLE_BUILDABLE,
    `SELECT b.* FROM buildable_rtree r CROSS JOIN ${TABLE_BUILDABLE} b ON b.id = r.id
     WHERE r.min_x <= ? AND r.max_x >= ? AND r.min_y <= ? AND r.max_y >= ?
       AND b.snapshot_id = ?${catFilter}
       AND b.x BETWEEN ? AND ? AND b.y BETWEEN ? AND ?`,
    [b.maxX, b.minX, b.maxY, b.minY, snapshotId, ...(wanted ?? []), b.minX, b.maxX, b.minY, b.maxY],
  );
}

/** `%!.17g` round-trips every double exactly; SQLite's own JSON rendering keeps only 15 digits. */
const exactReal = (col: string) => `printf('%!.17g', ${col})`;
const exactRealOrNull = (col: string) => `iif(${col} IS NULL, NULL, ${exactReal(col)})`;

type PointTuple = [string, string, BuildableCategory, string, string, string, string | null, string | null, string | null];

/** The covering index `buildablePoints` reads (snapshot.sql). Older snapshot files get it on open. */
export const POINT_INDEX = 'idx_buildable_category_points';
/** The unique `(snapshot_id, key)` index (snapshot.sql). */
export const KEY_INDEX = 'idx_buildable_snapshot_key';
/** The narrower `(snapshot_id, category)` index `POINT_INDEX` replaced. Older files drop it on open. */
export const REPLACED_CATEGORY_INDEX = 'idx_buildable_snapshot_category';

/**
 * Phase 2.1 §3a: every buildable in `categories` as a map point, in one query, with only the
 * columns the machine layer reads and no Zod.
 *
 * Every column read is in the `idx_buildable_category_points` covering index, so the query reads
 * only that index's pages, which hold each category's rows together. Reading the table instead
 * (OPFS page reads, machine rows spread over most pages) was most of the map's first-open time.
 *
 * SQLite builds the whole result as one JSON string, which is parsed once in JS. Pulling rows out
 * of sqlite-wasm one column at a time costs about 12 µs a row (≈ 0.4 s for 34k points); the JSON
 * path is about twice as fast. Reals go through `%!.17g` text so they come back bit-identical.
 * An empty `categories` returns no rows.
 */
export function buildablePoints(
  db: Db,
  snapshotId: string,
  categories: readonly BuildableCategory[],
): BuildablePoint[] {
  const wanted = [...new Set(categories)];
  if (wanted.length === 0) return [];
  const json = db.selectValue(
    `SELECT json_group_array(json_array(
         key, class_short, category, ${exactReal('x')}, ${exactReal('y')}, ${exactReal('z')},
         recipe_short, ${exactRealOrNull('clock')}, ${exactRealOrNull('production_boost')}))
       FROM ${TABLE_BUILDABLE}
      WHERE snapshot_id = ? AND category IN (${placeholders(wanted.length)})`,
    [snapshotId, ...wanted] as never,
  ) as string;
  const rows = JSON.parse(json) as PointTuple[];
  const out = new Array<BuildablePoint>(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    out[i] = {
      key: r[0],
      class_short: r[1],
      category: r[2],
      x: Number(r[3]) as BuildablePoint['x'],
      y: Number(r[4]) as BuildablePoint['y'],
      z: Number(r[5]) as BuildablePoint['z'],
      recipe_short: r[6],
      clock: (r[7] === null ? null : Number(r[7])) as BuildablePoint['clock'],
      production_boost: r[8] === null ? null : Number(r[8]),
    };
  }
  return out;
}

export function buildablesByKeys(db: Db, snapshotId: string, keys: readonly string[]): BuildableRow[] {
  const out: BuildableRow[] = [];
  for (const part of chunks([...new Set(keys)], KEY_CHUNK)) {
    out.push(
      ...select<BuildableRow>(
        db,
        TABLE_BUILDABLE,
        `SELECT * FROM ${TABLE_BUILDABLE} WHERE snapshot_id = ? AND key IN (${placeholders(part.length)})`,
        [snapshotId, ...part],
      ),
    );
  }
  return out;
}

/**
 * Edges whose `from_buildable_id` or `to_buildable_id` is in `buildableIds` (buildable.id, as
 * returned on the buildable rows). Each edge appears once.
 */
export function edgesTouching(db: Db, snapshotId: string, buildableIds: readonly number[]): EdgeRow[] {
  const seen = new Map<string, EdgeRow>();
  for (const part of chunks([...new Set(buildableIds)], KEY_CHUNK)) {
    const ph = placeholders(part.length);
    for (const col of ['from_buildable_id', 'to_buildable_id'] as const) {
      const rows = select<EdgeRow>(
        db,
        TABLE_EDGE,
        `SELECT * FROM ${TABLE_EDGE} WHERE snapshot_id = ? AND ${col} IN (${ph})`,
        [snapshotId, ...part],
      );
      for (const e of rows) seen.set(`${e.from_component_id}:${e.to_component_id}`, e);
    }
  }
  return [...seen.values()];
}

/** `foundation_tile` rows whose 16 m tile overlaps `bbox` (game cm). */
export function foundationTilesInBBox(db: Db, snapshotId: string, bbox: BBox): FoundationTileRow[] {
  const b = normBox(bbox);
  const t = (v: number) => Math.floor(v / FOUNDATION_TILE_CM);
  return select<FoundationTileRow>(
    db,
    TABLE_FOUNDATION_TILE,
    `SELECT * FROM ${TABLE_FOUNDATION_TILE}
     WHERE snapshot_id = ? AND tile_x BETWEEN ? AND ? AND tile_y BETWEEN ? AND ?`,
    [snapshotId, t(b.minX), t(b.maxX), t(b.minY), t(b.maxY)],
  );
}

/**
 * Phase 2.2: the four columns floor detection reads, for tiles in `bbox`, as one JSON array (a
 * real factory has a few thousand tiles; row objects cost more than the query).
 */
export function foundationTileCounts(db: Db, snapshotId: string, bbox: BBox): FoundationTileRow[] {
  const b = normBox(bbox);
  const t = (v: number) => Math.floor(v / FOUNDATION_TILE_CM);
  const json = db.selectValue(
    `SELECT json_group_array(json_array(tile_x, tile_y, z_bucket, count)) FROM ${TABLE_FOUNDATION_TILE}
      WHERE snapshot_id = ? AND tile_x BETWEEN ? AND ? AND tile_y BETWEEN ? AND ?`,
    [snapshotId, t(b.minX), t(b.maxX), t(b.minY), t(b.maxY)] as never,
  ) as string;
  return (JSON.parse(json) as [number, number, number, number][]).map(
    ([tile_x, tile_y, z_bucket, count]) => ({ snapshot_id: snapshotId, tile_x, tile_y, z_bucket, count }) as FoundationTileRow,
  );
}

/** Row counts per table for a snapshot (debug panel / tests). */
export function tableCounts(db: Db, snapshotId: string, tables: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of tables) {
    out[t] = Number(db.selectValue(`SELECT count(*) FROM "${t}" WHERE snapshot_id = ?`, [snapshotId]) ?? 0);
  }
  return out;
}

/**
 * Every row of every per-snapshot data table for one snapshot, in model row shape.
 * Used by `exportSnapshotTables` (Step 5). Empty tables are omitted.
 */
/**
 * A whole table of one snapshot as model rows, in rowid order, in one crossing out of SQLite
 * (`json_group_array`, as `buildablePoints`): `selectObjects` builds one object per row through
 * the wasm boundary, which is most of the time on a 150k-row save. Reals are written with 17
 * digits (`json(printf('%!.17g'))`, kept verbatim as JSON numbers) so they come back exactly;
 * booleans as in `fromSqlRow`. `schema` reads an
 * attached file (`previous`) instead of the main one. Phase 3: the line derive and the diff.
 */
export function tableRowsJson<T = Record<string, unknown>>(
  db: Db,
  table: string,
  snapshotId: string,
  schema: string | null = null,
  /** Columns not read; they come back as ''. (The rules never read `buildable.class_path`.) */
  blank: ReadonlySet<string> = NO_COLUMNS,
): T[] {
  const { columns, booleans } = tableColumns(table);
  const from = schema ? `${schema}.${quoteIdent(table)}` : quoteIdent(table);
  const reals = realColumns(db, table, schema);
  // REAL columns go out as 17-digit text (JSON's own real format keeps 15) and are read back with
  // Number below; every other value goes through json_array as is. The snapshot id is known.
  const cols = columns.map((c) => {
    const q = quoteIdent(c);
    if (c === 'snapshot_id' || blank.has(c)) return 'NULL';
    const r = reals.get(c);
    if (r === undefined) return q;
    return r ? `printf('%!.17g', ${q})` : `iif(${q} IS NULL, NULL, printf('%!.17g', ${q}))`;
  });
  const json = db.selectValue(
    `SELECT json_group_array(json_array(${cols.join(', ')})) FROM (SELECT * FROM ${from} WHERE snapshot_id = ? ORDER BY rowid)`,
    [snapshotId] as never,
  ) as string | null;
  const tuples = JSON.parse(json ?? '[]') as unknown[][];
  const kinds = columns.map((c) => (c === 'snapshot_id' ? 3 : blank.has(c) ? 4 : booleans.has(c) ? 1 : reals.has(c) ? 2 : 0));
  const n = columns.length;
  const out = new Array<T>(tuples.length);
  for (let i = 0; i < tuples.length; i++) {
    const t = tuples[i];
    const row: Record<string, unknown> = {};
    for (let j = 0; j < n; j++) {
      const v = t[j];
      const k = kinds[j];
      row[columns[j]] = k === 3 ? snapshotId : k === 4 ? '' : v === null || k === 0 ? v : k === 1 ? v === 1 || v === true : +(v as string);
    }
    out[i] = row as T;
  }
  return out;
}

const NO_COLUMNS: ReadonlySet<string> = new Set();

const realCache = new Map<string, Map<string, boolean>>();

/** The table's REAL-declared columns, each with whether it is NOT NULL. */
function realColumns(db: Db, table: string, schema: string | null): Map<string, boolean> {
  let m = realCache.get(table);
  if (!m) {
    const info = db.selectObjects(`PRAGMA ${schema ? `${schema}.` : ''}table_info(${quoteIdent(table)})`) as { name: string; type: string; notnull: number }[];
    m = new Map(info.filter((c) => /REAL|FLOA|DOUB/i.test(c.type)).map((c) => [c.name, c.notnull === 1]));
    realCache.set(table, m);
  }
  return m;
}

/** `tableRowsJson` for each table; empty tables are left out (as `snapshotTableRows`). */
export function snapshotTablesJson(
  db: Db,
  snapshotId: string,
  tables: readonly string[],
  schema: string | null = null,
  blank: Readonly<Record<string, ReadonlySet<string>>> = {},
): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const t of tables) {
    const rows = tableRowsJson(db, t, snapshotId, schema, blank[t]);
    if (rows.length > 0) out[t] = rows;
  }
  return out;
}

export function snapshotTableRows(db: Db, snapshotId: string, tables: readonly string[]): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const t of tables) {
    const rows = select<unknown>(db, t, `SELECT * FROM "${t}" WHERE snapshot_id = ? ORDER BY rowid`, [snapshotId]);
    if (rows.length > 0) out[t] = rows;
  }
  return out;
}

type MemberTuple = [string, string, BuildableCategory, string | null, string, string, string];

function memberRows(json: string): MemberRow[] {
  const rows = JSON.parse(json) as MemberTuple[];
  return rows.map((r) => ({
    key: r[0],
    class_short: r[1],
    category: r[2],
    recipe_short: r[3],
    x: Number(r[4]),
    y: Number(r[5]),
    z: Number(r[6]),
  })) as MemberRow[];
}

const MEMBER_COLUMNS = (p: string) =>
  `json_group_array(json_array(${p}key, ${p}class_short, ${p}category, ${p}recipe_short, ${exactReal(`${p}x`)}, ${exactReal(`${p}y`)}, ${exactReal(`${p}z`)}))`;

/**
 * Phase 2.2 §2: the lean rows membership needs, for every member-category buildable whose (x, y)
 * is in `bbox`.
 *
 * Reads only the map's covering index (`POINT_INDEX`), which holds every column here with each
 * category's rows together. The R*Tree join it replaced looked up one table row per hit: fine in
 * memory (Node tests), but in the browser each lookup is an OPFS page read, and a large outline
 * on a 150k-buildable save took over 5 s. Scanning the member categories' index pages is
 * sequential and a few times cheaper than that even for the whole map.
 */
export function memberRowsInBBox(db: Db, snapshotId: string, bbox: BBox): MemberRow[] {
  const b = normBox(bbox);
  const cats = [...MEMBER_CATEGORIES];
  const json = db.selectValue(
    `SELECT ${MEMBER_COLUMNS('')} FROM ${TABLE_BUILDABLE} INDEXED BY ${POINT_INDEX}
      WHERE snapshot_id = ? AND category IN (${placeholders(cats.length)})
        AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?`,
    [snapshotId, ...cats, b.minX, b.maxX, b.minY, b.maxY] as never,
  ) as string;
  return memberRows(json);
}

/**
 * The same lean rows by key (override targets outside the polygon). Unknown keys are skipped.
 * `INDEXED BY`: every column here is also in the map's covering index, and without the hint the
 * planner scans that index for the whole snapshot (~100 ms per chunk on 150k rows) instead of
 * seeking each key.
 */
export function memberRowsByKeys(db: Db, snapshotId: string, keys: readonly string[]): MemberRow[] {
  const out: MemberRow[] = [];
  for (const part of chunks([...new Set(keys)], KEY_CHUNK)) {
    const json = db.selectValue(
      `SELECT ${MEMBER_COLUMNS('')} FROM ${TABLE_BUILDABLE} INDEXED BY ${KEY_INDEX}
        WHERE snapshot_id = ? AND key IN (${placeholders(part.length)})`,
      [snapshotId, ...part] as never,
    ) as string;
    out.push(...memberRows(json));
  }
  return out;
}

/**
 * Roadmap 4.2: what `rules.worldBalance` needs beyond the line tables: resource nodes with an
 * extractor on them, and the output and fuel slots of extractors and generators.
 */
export function balanceInputs(db: Db, snapshotId: string): { nodes: ResourceNodeRow[]; inventory: InventoryItemRow[] } {
  const nodes = select<ResourceNodeRow>(
    db,
    'resource_node',
    'SELECT * FROM resource_node WHERE snapshot_id = ? AND extractor_id IS NOT NULL ORDER BY rowid',
    [snapshotId],
  );
  const inventory = select<InventoryItemRow>(
    db,
    'inventory_item',
    `SELECT i.* FROM inventory_item i JOIN buildable b ON b.id = i.buildable_id
     WHERE i.snapshot_id = ? AND i.role IN ('output', 'fuel') AND b.category IN ('extractor', 'generator')
     ORDER BY i.rowid`,
    [snapshotId],
  );
  return { nodes, inventory };
}

// ---- Network map layers (transport-map-layers-plan.md) ---------------------------------------

/** Classes drawn as hypertube stops: the entrances (passthroughs and supports are left out). */
export const HYPERTUBE_STOP_CLASSES = ['Build_PipeHyperStart_C'] as const;

function jsonRows<T>(db: Db, sql: string, bind: unknown[]): T[] {
  return JSON.parse((db.selectValue(sql, bind as never) as string | null) ?? '[]') as T[];
}

/**
 * The Networks layers' data for one snapshot, three small queries. Stations come from `station`
 * (placed at their buildable), tube entrances from `buildable`, drone pairs from `drone_route`.
 */
export function networkData(db: Db, snapshotId: string): NetworkData {
  const stops: NetworkStop[] = [];
  for (const [kind, key, name, x, y] of jsonRows<[NetworkStop['kind'], string, string, number, number]>(
    db,
    `SELECT json_group_array(json_array(s.type, s.key, s.name, b.x, b.y))
       FROM station s JOIN ${TABLE_BUILDABLE} b ON b.id = s.buildable_id
      WHERE s.snapshot_id = ?`,
    [snapshotId],
  )) {
    stops.push({ kind, key, name, x, y });
  }
  for (const [key, x, y] of jsonRows<[string, number, number]>(
    db,
    `SELECT json_group_array(json_array(key, x, y)) FROM ${TABLE_BUILDABLE}
      WHERE snapshot_id = ? AND class_short IN (${placeholders(HYPERTUBE_STOP_CLASSES.length)})`,
    [snapshotId, ...HYPERTUBE_STOP_CLASSES],
  )) {
    stops.push({ kind: 'hypertube', key, name: '', x, y });
  }

  const drones: DroneLink[] = jsonRows<[string, string, number, number, string, number, number]>(
    db,
    `SELECT json_group_array(json_array(r.port_key, sa.name, ba.x, ba.y, sb.name, bb.x, bb.y))
       FROM drone_route r
       JOIN station sa ON sa.snapshot_id = r.snapshot_id AND sa.key = r.port_key
       JOIN ${TABLE_BUILDABLE} ba ON ba.id = sa.buildable_id
       JOIN station sb ON sb.snapshot_id = r.snapshot_id AND sb.key = r.destination_port_key
       JOIN ${TABLE_BUILDABLE} bb ON bb.id = sb.buildable_id
      WHERE r.snapshot_id = ?`,
    [snapshotId],
  ).map(([key, an, ax, ay, bn, bx, by]) => ({ key, from: { x: ax, y: ay, name: an }, to: { x: bx, y: by, name: bn } }));

  const paths = pathRows(db, `snapshot_id = ? AND kind NOT IN (${placeholders(HEAVY_KINDS.length)})`, [snapshotId, ...HEAVY_KINDS]);

  const heavyCounts: Record<HeavyNetworkKind, number> = { belt: 0, pipe: 0, power: 0 };
  for (const r of db.selectObjects(
    `SELECT kind, count(*) AS n FROM ${TABLE_NETWORK_PATH}
      WHERE snapshot_id = ? AND kind IN (${placeholders(HEAVY_KINDS.length)}) GROUP BY kind`,
    [snapshotId, ...HEAVY_KINDS],
  )) {
    heavyCounts[r.kind as HeavyNetworkKind] = Number(r.n);
  }

  return { paths, stops, drones, heavyCounts };
}

const HEAVY_KINDS: readonly HeavyNetworkKind[] = ['belt', 'pipe', 'power'];

function pathRows(db: Db, where: string, params: (string | number)[]): NetworkPathPoint[] {
  return jsonRows<[NetworkPathPoint['kind'], string, string, string, number]>(
    db,
    `SELECT json_group_array(json_array(kind, key, name, json(coords), length_m)) FROM ${TABLE_NETWORK_PATH} WHERE ${where}`,
    params,
  ).map(([kind, key, name, coords, length_m]) => ({ kind, key, name, coords: coords as unknown as number[], length_m }));
}

/** Every belt, pipe or power line in a snapshot (the heavy Networks kinds, loaded on their own). */
export function networkPaths(db: Db, snapshotId: string, kind: HeavyNetworkKind): NetworkPathPoint[] {
  return pathRows(db, 'snapshot_id = ? AND kind = ?', [snapshotId, kind]);
}

/**
 * Belts and pipes whose box overlaps `bbox`, each with its actor height (the buildable row's z, by
 * key), for the factory floor viewer. A full pass over the belt and pipe rows: tens of
 * thousands at most, and the bbox test is on columns of the same row.
 */
export function floorPlanPaths(db: Db, snapshotId: string, bbox: BBox): FloorPlanPath[] {
  const b = normBox(bbox);
  return jsonRows<['belt' | 'pipe', string, string, number[], string | null]>(
    db,
    `SELECT json_group_array(json_array(p.kind, p.key, p.name, json(p.coords), ${exactRealOrNull('b.z')}))
       FROM ${TABLE_NETWORK_PATH} p
       LEFT JOIN ${TABLE_BUILDABLE} b INDEXED BY ${KEY_INDEX} ON b.snapshot_id = p.snapshot_id AND b.key = p.key
      WHERE p.snapshot_id = ? AND p.kind IN ('belt', 'pipe')
        AND p.max_x >= ? AND p.min_x <= ? AND p.max_y >= ? AND p.min_y <= ?`,
    [snapshotId, b.minX, b.maxX, b.minY, b.maxY],
  ).map(([kind, key, name, coords, z]) => ({ kind, key, name, coords, z: z === null ? null : Number(z) }));
}

/** A pole's label from its class: "Power pole Mk2", "Double wall outlet Mk1", "Power tower". */
export function powerPoleName(classShort: string): string {
  const m = /^Build_Power(PoleWallDouble|PoleWall|Pole|TowerPlatform|Tower)(?:Mk(\d+))?_C$/.exec(classShort);
  if (!m) return 'Power pole';
  const base = { PoleWallDouble: 'Double wall outlet', PoleWall: 'Wall outlet', Pole: 'Power pole', TowerPlatform: 'Power tower platform', Tower: 'Power tower' }[m[1]]!;
  return m[1].startsWith('Tower') ? base : `${base} Mk${m[2] ?? '1'}`;
}

/**
 * Power poles, wall outlets and power towers in a snapshot, drawn as dots with the Power switch.
 * They are `power` buildables, so this reads the map's covering index only.
 */
export function powerPoles(db: Db, snapshotId: string): NetworkStop[] {
  return jsonRows<[string, string, number, number]>(
    db,
    `SELECT json_group_array(json_array(key, class_short, x, y)) FROM ${TABLE_BUILDABLE}
      WHERE snapshot_id = ? AND category = 'power'
        AND (class_short LIKE 'Build_PowerPole%' OR class_short LIKE 'Build_PowerTower%')`,
    [snapshotId],
  ).map(([key, cls, x, y]) => ({ kind: 'power', key, name: powerPoleName(cls), x, y }));
}

/** A pump's or valve's label from its class: "Pipeline pump Mk1", "Pipeline pump Mk2", "Valve". */
export function pipeFittingName(classShort: string): string {
  const m = /^Build_PipelinePump(Mk(\d+))?_C$/i.exec(classShort);
  if (m) return `Pipeline pump Mk${m[2] ?? '1'}`;
  return /^Build_Valve/i.test(classShort) ? 'Valve' : 'Pipeline pump';
}

/**
 * Pipeline pumps and valves in a snapshot, drawn as dots with the Pipes switch. They are
 * `logistics` buildables, so this reads the map's covering index only.
 */
export function pipeFittings(db: Db, snapshotId: string): NetworkStop[] {
  return jsonRows<[string, string, number, number]>(
    db,
    `SELECT json_group_array(json_array(key, class_short, x, y)) FROM ${TABLE_BUILDABLE}
      WHERE snapshot_id = ? AND category = 'logistics'
        AND (class_short LIKE 'Build_PipelinePump%' OR class_short LIKE 'Build_Valve%')`,
    [snapshotId],
  ).map(([key, cls, x, y]) => ({ kind: 'pipe', key, name: pipeFittingName(cls), x, y }));
}

// ---- Resource nodes on the map -----------------------------------------------------------------

/** Every resource node in the snapshot with the machine on it, for the node dots and extractor popups. */
export function resourceNodePoints(db: Db, snapshotId: string): ResourceNodePoint[] {
  const json = db.selectValue(
    `SELECT json_group_array(json_array(
         n.key, n.resource_short, n.purity, ${exactReal('n.x')}, ${exactReal('n.y')}, ${exactReal('n.z')}, b.key, b.class_short))
       FROM resource_node n LEFT JOIN ${TABLE_BUILDABLE} b ON b.id = n.extractor_id AND b.snapshot_id = n.snapshot_id
      WHERE n.snapshot_id = ?`,
    [snapshotId] as never,
  ) as string;
  return (JSON.parse(json) as [string, string, ResourceNodePoint['purity'], string, string, string, string | null, string | null][]).map((r) => ({
    key: r[0],
    resource_short: r[1],
    purity: r[2],
    x: Number(r[3]),
    y: Number(r[4]),
    z: Number(r[5]),
    extractor_key: r[6],
    extractor_class: r[7],
  }));
}
