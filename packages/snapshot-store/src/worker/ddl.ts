import { TABLE_BUILDABLE_RTREE, TABLE_META, TABLE_SNAPSHOT } from '@satisfactories/model';

/**
 * `snapshot.sql` split for the file-per-snapshot layout.
 *
 * - `manifest`: `meta` + `snapshot` (one small DB per world).
 * - `snapTables`: `meta` + every per-snapshot data table, **without** primary keys, secondary
 *   indexes or the R*Tree, so a fresh snapshot file can be bulk-loaded.
 * - `snapIndexes`: what was left out, run after the load: one `CREATE UNIQUE INDEX` per stripped
 *   primary key, the DDL's `CREATE INDEX`es, and the R*Tree.
 *
 * Row layout, columns and constraints other than the primary keys are the DDL's own, so the
 * Zod/SQL parity contract (Step 3) is unchanged. A unique index enforces the same uniqueness as
 * a non-INTEGER primary key on a rowid table (which SQLite implements as an automatic unique index).
 */
export type SplitDdl = {
  manifest: string;
  snapTables: string;
  snapIndexes: string[];
  /** Table → primary key columns, for the tables whose inline PRIMARY KEY was moved to an index. */
  primaryKeys: Record<string, string[]>;
};

const MANIFEST_TABLES = new Set<string>([TABLE_META, TABLE_SNAPSHOT]);

/** Split SQL text into statements. The DDL has no `;` inside strings; `--` comments are dropped. */
export function splitStatements(sql: string): string[] {
  const noComments = sql
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
  return noComments
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const CREATE_TABLE = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([A-Za-z_][\w]*)"?\s*\(/i;
const CREATE_VIRTUAL = /^CREATE\s+VIRTUAL\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([A-Za-z_][\w]*)"?/i;
const CREATE_INDEX = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s/i;
/** A trailing table-level `PRIMARY KEY (a, b, ...)` clause, with the comma before it. */
const TABLE_PK = /,\s*PRIMARY\s+KEY\s*\(([^)]*)\)\s*\)\s*$/i;

export function pkIndexName(table: string): string {
  return `pk_${table}`;
}

export function splitDdl(ddl: string, opts: { deferPrimaryKeys?: boolean } = {}): SplitDdl {
  const deferPk = opts.deferPrimaryKeys ?? true;
  const manifest: string[] = [];
  const snapTables: string[] = [];
  const indexes: string[] = [];
  const rtree: string[] = [];
  const primaryKeys: Record<string, string[]> = {};

  for (const stmt of splitStatements(ddl)) {
    const virt = CREATE_VIRTUAL.exec(stmt);
    if (virt) {
      if (virt[1] !== TABLE_BUILDABLE_RTREE) throw new Error(`Unexpected virtual table in snapshot.sql: ${virt[1]}`);
      rtree.push(stmt);
      continue;
    }
    if (CREATE_INDEX.test(stmt)) {
      indexes.push(stmt);
      continue;
    }
    const table = CREATE_TABLE.exec(stmt);
    if (!table) throw new Error(`Unexpected statement in snapshot.sql: ${stmt.slice(0, 60)}`);
    const name = table[1];
    if (name === TABLE_META) {
      manifest.push(stmt);
      snapTables.push(stmt);
    } else if (MANIFEST_TABLES.has(name)) {
      manifest.push(stmt);
    } else {
      const pk = deferPk ? TABLE_PK.exec(stmt) : null;
      if (pk) {
        primaryKeys[name] = pk[1].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
        snapTables.push(stmt.replace(TABLE_PK, '\n)'));
      } else {
        snapTables.push(stmt);
      }
    }
  }

  const pkIndexes = Object.entries(primaryKeys).map(
    ([t, cols]) =>
      `CREATE UNIQUE INDEX IF NOT EXISTS ${pkIndexName(t)} ON ${t} (${cols.map((c) => `"${c}"`).join(', ')})`,
  );
  return {
    manifest: manifest.map((s) => `${s};`).join('\n'),
    snapTables: snapTables.map((s) => `${s};`).join('\n'),
    snapIndexes: [...pkIndexes, ...indexes, ...rtree],
    primaryKeys,
  };
}
