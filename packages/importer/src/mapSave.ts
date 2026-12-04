/**
 * `mapSave` (Step 6 Track 1b): a parsed save → snapshot row, table rows and import report.
 * Pure: no worker, DOM or I/O. Never throws on odd save content; what it can't read is counted
 * in the report instead. Property paths and the evidence for each are in this package's README.
 */
import type {
  BuildableRow,
  ClockFraction,
  Cm,
  ComponentRow,
  ConnectionState,
  EdgeRow,
  FoundationTileRow,
  ImportReport,
  InventoryItemRow,
  MapMarkerRow,
  MapSave,
  MapSaveResult,
  ResourceNodeRow,
  SnapshotInput,
  SnapshotTables,
  NetworkPathRow,
  UnknownObjectRow,
} from '@satisfactories/model';
import { IMPORT_REPORT_VERSION } from '@satisfactories/model';
import { createLookup, type ReferenceDataset } from '@satisfactories/reference';
import { WORLD_NODE_CLASSES, createWorldNodeLookup, type WorldNodeLookup } from '@satisfactories/reference/world-nodes';
import { categorize, isBuildClass, isFoundationOrFloor, isVehicleClass, type BuildableCategory, type CategorySource } from './categories';
import { componentKind, orderPair, portRole, type PortRole } from './ports';
import {
  arrayValues,
  enumValue,
  hasBenignTrailingData,
  hasMeaningfulTrailingData,
  hasRawBytes,
  num,
  ref,
  shortClass,
  suffixOf,
} from './props';
import type { SaveLike, SaveObjectLike } from './saveLike';
import { mapNetworks } from './networks';
import { mapTransport } from './transport';

export const DEFAULT_UNKNOWN_OBJECT_CAP = 10_000;
/** Foundation tile size in cm: 16 m × 16 m, z in 1 m buckets (handoff §2). */
export const TILE_CM = 1600;
export const Z_BUCKET_CM = 100;

const SHARD = 'Desc_CrystalShard_C';
const PURITY: Record<string, ResourceNodeRow['purity']> = { RP_Inpure: 'impure', RP_Impure: 'impure', RP_Normal: 'normal', RP_Pure: 'pure' };

/** Actor property → inventory role, checked before the component's name. */
const INVENTORY_PROPS: [string, InventoryItemRow['role']][] = [
  ['mInputInventory', 'input'],
  ['mOutputInventory', 'output'],
  ['mFuelInventory', 'fuel'],
  ['mInventoryPotential', 'potential'],
  ['mStorageInventory', 'storage'],
  ['mInventory', 'storage'],
];

let worldNodeLookup: WorldNodeLookup | null = null;
const worldNodes = () => (worldNodeLookup ??= createWorldNodeLookup());

const now: () => number =
  typeof globalThis.performance?.now === 'function' ? () => globalThis.performance.now() : () => Date.now();

type Buildable = { row: BuildableRow; obj: SaveObjectLike; source: CategorySource };
type Component = { row: ComponentRow; obj: SaveObjectLike; role: PortRole; parent: Buildable };

function inventoryRoleFromName(name: string): InventoryItemRow['role'] {
  if (/potential/i.test(name)) return 'potential';
  if (/fuel/i.test(name)) return 'fuel';
  if (/output/i.test(name)) return 'output';
  if (/input/i.test(name)) return 'input';
  return 'storage';
}

/** Struct value of a vector property: `{x,y,z}` or a struct with `X`/`Y`/`Z` properties. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function vec(v: any): { x: number; y: number; z: number } | null {
  if (!v || typeof v !== 'object') return null;
  if (typeof v.x === 'number' && typeof v.y === 'number' && typeof v.z === 'number') return { x: v.x, y: v.y, z: v.z };
  const p = v.properties;
  const x = p?.X?.value, y = p?.Y?.value, z = p?.Z?.value;
  if (typeof x === 'number' && typeof y === 'number' && typeof z === 'number') return { x, y, z };
  return null;
}

class Warnings {
  private counts = new Map<string, number>();
  add(kind: string, n = 1) {
    if (n > 0) this.counts.set(kind, (this.counts.get(kind) ?? 0) + n);
  }
  /** One message per kind, with its count. */
  messages(): string[] {
    return [...this.counts].map(([k, n]) => `${k} (${n})`);
  }
}

export function mapSaveImpl(
  raw: Parameters<MapSave<SaveLike, ReferenceDataset>>[0],
  header: Parameters<MapSave<SaveLike, ReferenceDataset>>[1],
  reference: ReferenceDataset,
  opts: Parameters<MapSave<SaveLike, ReferenceDataset>>[3],
): MapSaveResult {
  const sid = opts.snapshotId;
  const cap = opts.unknownObjectCap ?? DEFAULT_UNKNOWN_OBJECT_CAP;
  const includeTransport = opts.includeProvisionalTransport ?? true;
  const look = createLookup(reference, { datasetId: reference.datasetId, items: {}, buildings: {}, recipes: {} });
  const warn = new Warnings();
  const timings: Record<string, number> = {};
  const phase = <T>(name: string, fn: () => T): T => {
    const t0 = now();
    try {
      return fn();
    } finally {
      timings[name] = Math.max(0, now() - t0);
    }
  };

  // ── index ────────────────────────────────────────────────────────────────
  const { objects, byName } = phase('index', () => {
    const objects: SaveObjectLike[] = [];
    for (const level of Object.values(raw.save?.levels ?? {})) {
      for (const o of level?.objects ?? []) if (o && typeof o.instanceName === 'string' && typeof o.typePath === 'string') objects.push(o);
    }
    const byName = new Map<string, SaveObjectLike>();
    for (const o of objects) byName.set(o.instanceName, o);
    return { objects, byName };
  });

  // ── buildable ────────────────────────────────────────────────────────────
  const buildables: Buildable[] = [];
  const buildableByKey = new Map<string, Buildable>();
  const unresolved = new Map<string, { classPath: string; classShort: string; count: number }>();
  let productionLike = 0;
  let productionUnresolved = 0;
  phase('buildable', () => {
    for (const o of objects) {
      if (o.parentEntityName) continue; // components belong to their actor
      const cls = shortClass(o.typePath);
      if (!isBuildClass(cls) && !isVehicleClass(cls, o.typePath)) continue;
      if (buildableByKey.has(o.instanceName)) continue;
      const { category, source } = categorize(cls, o.typePath, look.getBuilding);
      const t = o.transform;
      const recipe = ref(o, 'mCurrentRecipe');
      const potentialKey = o.properties?.mInventoryPotential !== undefined;
      const clock = num(o, 'mCurrentPotential') ?? (potentialKey || isMachine(category) ? 1 : null);
      const boost = num(o, 'mCurrentProductionBoost') ?? (category === 'production' ? 1 : null);
      const row: BuildableRow = {
        id: buildables.length + 1,
        snapshot_id: sid,
        key: o.instanceName,
        class_short: cls,
        class_path: o.typePath,
        category,
        x: (t?.translation?.x ?? 0) as Cm,
        y: (t?.translation?.y ?? 0) as Cm,
        z: (t?.translation?.z ?? 0) as Cm,
        qx: t?.rotation?.x ?? 0,
        qy: t?.rotation?.y ?? 0,
        qz: t?.rotation?.z ?? 0,
        qw: t?.rotation?.w ?? 1,
        recipe_short: recipe ? shortClass(recipe) : null,
        clock: clock as ClockFraction | null,
        production_boost: boost,
        shards: null, // filled in the component phase from the potential inventory
        partial: hasRawBytes(o) || hasMeaningfulTrailingData(o),
      };
      if (!t) warn.add('Buildables with no transform, placed at 0,0,0');
      const b: Buildable = { row, obj: o, source };
      buildables.push(b);
      buildableByKey.set(o.instanceName, b);
      if (source === 'unresolved') {
        const u = unresolved.get(o.typePath) ?? { classPath: o.typePath, classShort: cls, count: 0 };
        u.count++;
        unresolved.set(o.typePath, u);
      }
      if (recipe || category === 'production') {
        productionLike++;
        if (source === 'unresolved') productionUnresolved++;
      }
    }
  });

  // ── component + inventory_item ───────────────────────────────────────────
  const components: Component[] = [];
  const componentByKey = new Map<string, Component>();
  const inventory: InventoryItemRow[] = [];
  let partialComponents = 0;
  phase('component', () => {
    const seen = new Set<string>();
    const consider = (c: SaveObjectLike, parent: Buildable) => {
      if (seen.has(c.instanceName)) return;
      seen.add(c.instanceName);
      const cls = shortClass(c.typePath);
      const portName = suffixOf(c.instanceName, parent.obj.instanceName);
      const potentialKey = ref(parent.obj, 'mInventoryPotential');
      const kind = componentKind(cls, portName, potentialKey === c.instanceName);
      const isPartial = hasRawBytes(c) || hasMeaningfulTrailingData(c);
      if (isPartial) {
        partialComponents++;
        parent.row.partial = true;
      }
      const row: ComponentRow = {
        id: components.length + 1,
        snapshot_id: sid,
        key: c.instanceName,
        parent_id: parent.row.id,
        class_short: cls,
        kind,
        port_name: portName,
        connection_state: null,
      };
      const comp: Component = { row, obj: c, role: portRole(c, portName, kind), parent };
      components.push(comp);
      componentByKey.set(c.instanceName, comp);

      if (kind === 'inventory' || kind === 'potential') {
        let role: InventoryItemRow['role'] | undefined;
        for (const [p, r] of INVENTORY_PROPS) if (ref(parent.obj, p) === c.instanceName) { role = r; break; }
        role ??= kind === 'potential' ? 'potential' : inventoryRoleFromName(portName);
        let shards = 0;
        arrayValues(c, 'mInventoryStacks').forEach((stack, slot) => {
          const item = stack?.properties?.Item?.value?.itemReference?.pathName;
          const count = stack?.properties?.NumItems?.value;
          if (typeof item !== 'string' || item === '' || typeof count !== 'number' || count <= 0) return; // empty slot
          const itemShort = shortClass(item);
          inventory.push({ snapshot_id: sid, buildable_id: parent.row.id, role: role!, slot, item_short: itemShort, count: Math.trunc(count) });
          if (role === 'potential' && itemShort === SHARD) shards += count;
        });
        if (role === 'potential') parent.row.shards = Math.trunc(shards);
      }
    };
    // Children named by their actor first, then any that only name their parent.
    for (const b of buildables) {
      for (const r of b.obj.components ?? []) {
        const c = byName.get(r.pathName);
        if (c) consider(c, b);
      }
    }
    for (const o of objects) {
      if (!o.parentEntityName || seen.has(o.instanceName)) continue;
      const parent = buildableByKey.get(o.parentEntityName);
      if (parent) consider(o, parent);
    }
    // Machines that have a potential slot but no potential inventory in the save: no shards.
    for (const b of buildables) if (b.row.shards === null && b.obj.properties?.mInventoryPotential !== undefined) b.row.shards = 0;
  });

  // ── edge + connection_state ──────────────────────────────────────────────
  const edges: EdgeRow[] = [];
  const ports: Partial<Record<ConnectionState, number>> = {};
  phase('edge', () => {
    const done = new Set<string>();
    let unresolvedTargets = 0;
    let crossMedium = 0;
    for (const c of components) {
      const { kind } = c.row;
      if (kind !== 'conveyor_port' && kind !== 'pipe_port') continue;
      const target = ref(c.obj, 'mConnectedComponent');
      let state: ConnectionState;
      if (target && byName.has(target)) state = 'connected';
      else {
        if (target) unresolvedTargets++;
        state = hasRawBytes(c.obj) || hasMeaningfulTrailingData(c.obj) ? 'partial' : 'unconnected';
      }
      c.row.connection_state = state;
      ports[state] = (ports[state] ?? 0) + 1;
      if (state !== 'connected') continue;
      const other = componentByKey.get(target!);
      if (!other) continue; // target isn't on a buildable we keep
      if (other.row.kind !== kind) { crossMedium++; continue; }
      const pairKey = c.row.id < other.row.id ? `${c.row.id}:${other.row.id}` : `${other.row.id}:${c.row.id}`;
      if (done.has(pairKey)) continue;
      done.add(pairKey);
      const { from, to, known } = orderPair(c, c.role, other, other.role);
      edges.push({
        snapshot_id: sid,
        from_component_id: from.row.id,
        to_component_id: to.row.id,
        from_buildable_id: from.parent.row.id,
        to_buildable_id: to.parent.row.id,
        medium: kind === 'conveyor_port' ? 'belt' : 'pipe',
        direction_known: known,
      });
    }
    warn.add('Ports whose mConnectedComponent names an object not in the save, stored as unconnected', unresolvedTargets);
    warn.add('Connections between a belt port and a pipe port, skipped', crossMedium);
  });

  // ── resource_node ────────────────────────────────────────────────────────
  const resourceNodes: ResourceNodeRow[] = [];
  phase('resource_node', () => {
    const extractorByNode = new Map<string, number>();
    for (const b of buildables) {
      const node = ref(b.obj, 'mExtractableResource');
      if (node && !extractorByNode.has(node)) extractorByNode.set(node, b.row.id);
    }
    const world = worldNodes();
    let unknown = 0;
    for (const o of objects) {
      const kind = WORLD_NODE_CLASSES[shortClass(o.typePath)];
      // Well cores (the pressurizer's spot) have no purity, so they aren't resource_node rows.
      if (!kind || kind === 'core') continue;
      const t = o.transform?.translation;
      // Saves with randomised nodes write overrides; they win. Otherwise the map's own node.
      let res = ref(o, 'mResourceClassOverride');
      let purity = PURITY[enumValue(o, 'mPurityOverride') ?? ''];
      if (!res || !purity) {
        const n = world.resolve(o.instanceName, kind, t);
        if (!n || !n.purity) {
          unknown++;
          continue;
        }
        res = n.resource;
        purity = n.purity;
      }
      resourceNodes.push({
        snapshot_id: sid,
        key: o.instanceName,
        resource_short: shortClass(res),
        purity,
        x: (t?.x ?? 0) as Cm,
        y: (t?.y ?? 0) as Cm,
        z: (t?.z ?? 0) as Cm,
        extractor_id: extractorByNode.get(o.instanceName) ?? null,
      });
    }
    warn.add('Resource nodes not in the bundled node list and with no resource or purity in the save, skipped', unknown);
  });

  // ── foundation_tile ──────────────────────────────────────────────────────
  const tiles: FoundationTileRow[] = [];
  let lightweightInstances = 0;
  let tiled = 0;
  let otherArchitecture = 0;
  phase('foundation_tile', () => {
    const counts = new Map<string, FoundationTileRow>();
    for (const o of objects) {
      if (shortClass(o.typePath) !== 'FGLightweightBuildableSubsystem') continue;
      const list = o.specialProperties?.buildables;
      if (!Array.isArray(list)) continue;
      for (const group of list) {
        const cls = shortClass(group?.typeReference?.pathName ?? '');
        const instances = Array.isArray(group?.instances) ? group.instances : [];
        lightweightInstances += instances.length;
        if (!isFoundationOrFloor(cls)) { otherArchitecture += instances.length; continue; }
        for (const inst of instances) {
          const p = inst?.transform?.translation;
          if (!p || typeof p.x !== 'number' || typeof p.y !== 'number' || typeof p.z !== 'number') { warn.add('Lightweight foundations with no position, skipped'); continue; }
          tiled++;
          const tile_x = Math.floor(p.x / TILE_CM), tile_y = Math.floor(p.y / TILE_CM), z_bucket = Math.floor(p.z / Z_BUCKET_CM);
          const k = `${tile_x},${tile_y},${z_bucket}`;
          const row = counts.get(k);
          if (row) row.count++;
          else counts.set(k, { snapshot_id: sid, tile_x, tile_y, z_bucket, count: 1 });
        }
      }
    }
    tiles.push(...counts.values());
  });

  // ── map_marker ───────────────────────────────────────────────────────────
  const markers: MapMarkerRow[] = [];
  phase('map_marker', () => {
    const seenIds = new Set<string>();
    for (const o of objects) {
      if (shortClass(o.typePath) !== 'FGMapManager') continue;
      arrayValues(o, 'mMapMarkers').forEach((m, i) => {
        const p = m?.properties ?? {};
        const loc = vec(p.Location?.value);
        if (!loc) { warn.add('Map markers with no location, skipped'); return; }
        const rawId = p.MarkerID?.value;
        const idNum = typeof rawId === 'number' ? rawId : typeof rawId?.value === 'number' ? rawId.value : null;
        let id = String(idNum ?? i);
        if (seenIds.has(id)) id = `${id}#${i}`;
        seenIds.add(id);
        markers.push({
          snapshot_id: sid,
          id,
          name: typeof p.Name?.value === 'string' ? p.Name.value : '',
          x: loc.x as Cm,
          y: loc.y as Cm,
          z: loc.z as Cm,
          icon: typeof p.IconID?.value === 'number' ? String(p.IconID.value) : '',
        });
      });
    }
  });

  // ── provisional transport ────────────────────────────────────────────────
  let transport: ReturnType<typeof mapTransport> | null = null;
  if (includeTransport) {
    phase('transport', () => {
      try {
        const ids = new Map<string, number>();
        for (const b of buildables) ids.set(b.row.key, b.row.id);
        transport = mapTransport({ snapshotId: sid, objects, byName, buildableIds: ids });
      } catch (e) {
        // Provisional by design: an unexpected shape must not fail the import.
        warn.add(`Transport tables skipped after an error: ${e instanceof Error ? e.message : String(e)}`);
        transport = null;
      }
    });
  }

  // ── network shapes (map Networks layers) ─────────────────────────────────
  let networkPaths: NetworkPathRow[] = [];
  phase('networks', () => {
    try {
      networkPaths = mapNetworks(objects, byName).paths.map((p) => ({
        snapshot_id: sid,
        kind: p.kind,
        key: p.key,
        name: p.name,
        coords: JSON.stringify(p.coords),
        length_m: p.length_m,
        min_x: p.min_x as Cm,
        min_y: p.min_y as Cm,
        max_x: p.max_x as Cm,
        max_y: p.max_y as Cm,
      }));
    } catch (e) {
      // Only drawing depends on it: an unexpected shape must not fail the import.
      warn.add(`Network shapes skipped after an error: ${e instanceof Error ? e.message : String(e)}`);
      networkPaths = [];
    }
  });

  // ── unknown_object ───────────────────────────────────────────────────────
  const unknown: UnknownObjectRow[] = [];
  let unknownTotal = 0;
  let benignTrailing = 0;
  phase('unknown_object', () => {
    for (const o of objects) {
      if (hasBenignTrailingData(o)) benignTrailing++;
      let reason: UnknownObjectRow['reason'] | null = null;
      if (hasRawBytes(o)) reason = 'raw_bytes';
      else if (hasMeaningfulTrailingData(o)) reason = 'trailing_data';
      else if (buildableByKey.get(o.instanceName)?.source === 'unresolved') reason = 'unknown_class';
      if (!reason) continue;
      unknownTotal++;
      if (unknown.length < cap) unknown.push({ snapshot_id: sid, key: o.instanceName, class_path: o.typePath, reason });
    }
    if (unknownTotal > unknown.length) warn.add(`Unknown objects past the ${cap} cap, not stored`, unknownTotal - unknown.length);
  });

  // ── tables ───────────────────────────────────────────────────────────────
  const tables: SnapshotTables = {
    unknown_object: unknown,
    buildable: buildables.map((b) => b.row),
    foundation_tile: tiles,
    component: components.map((c) => c.row),
    edge: edges,
    inventory_item: inventory,
    resource_node: resourceNodes,
    map_marker: markers,
    network_path: networkPaths,
  };
  const tx = transport as ReturnType<typeof mapTransport> | null;
  if (tx) Object.assign(tables, tx.tables);

  // ── report ───────────────────────────────────────────────────────────────
  const categories: Partial<Record<BuildableCategory, number>> = {};
  let partialBuildables = 0;
  for (const b of buildables) {
    categories[b.row.category] = (categories[b.row.category] ?? 0) + 1;
    if (b.row.partial) partialBuildables++;
  }
  const tableCounts: Record<string, number> = {};
  for (const [name, rows] of Object.entries(tables)) tableCounts[name] = (rows as unknown[]).length;

  const datasetBuild = reference.buildVersion;
  if (datasetBuild === null) warn.add('Reference dataset has no game build, so a newer save cannot be detected');
  const saveIsNewer = datasetBuild !== null && header.buildVersion > datasetBuild;
  if (saveIsNewer) warn.add(`Save build ${header.buildVersion} is newer than the reference dataset's ${datasetBuild}`);

  const ownMessages = warn.messages();
  const parserWarnings = raw.warnings ?? { rawBytesObjects: 0, trailingDataObjects: 0, messages: [], total: 0 };
  const top = [...unresolved.values()].sort((a, b) => b.count - a.count || a.classShort.localeCompare(b.classShort)).slice(0, 50);
  const report: ImportReport = {
    reportVersion: IMPORT_REPORT_VERSION,
    tables: tableCounts,
    categories,
    unresolvedClasses: {
      top,
      distinct: unresolved.size,
      total: [...unresolved.values()].reduce((s, u) => s + u.count, 0),
    },
    unresolvedProductionShare: productionLike ? productionUnresolved / productionLike : 0,
    partial: { buildables: partialBuildables, components: partialComponents },
    ports,
    unknownObjects: { total: unknownTotal, stored: unknown.length },
    foundations: { lightweightInstances, tiled, otherArchitecture },
    provisionalTransport: { included: includeTransport && tx !== null, missingPaths: tx ? tx.missingPaths : [] },
    warnings: {
      total: parserWarnings.total + ownMessages.length,
      rawBytesObjects: parserWarnings.rawBytesObjects,
      trailingDataObjects: parserWarnings.trailingDataObjects,
      sample: [
        ...ownMessages,
        ...(benignTrailing ? [`Objects ending in four zero bytes, treated as fully read (${benignTrailing})`] : []),
        ...parserWarnings.messages,
      ].slice(0, 50),
    },
    hasMods: header.isModdedSave,
    reference: { datasetId: reference.datasetId, buildVersion: datasetBuild, saveIsNewer },
    mapTimings: timings,
  };

  const snapshot: SnapshotInput = {
    id: sid,
    imported_at: opts.importedAt,
    save_identifier: header.saveIdentifier,
    session_name: header.sessionName,
    save_name: header.saveName,
    header_version: header.headerVersion,
    save_version: header.saveVersion,
    build_version: String(header.buildVersion),
    save_data_hash: header.saveDataHash,
    file_size: Math.trunc(opts.fileSize),
    file_mtime: opts.fileMtime,
    play_seconds: Math.trunc(header.playDurationSeconds),
    save_datetime: header.saveDateTime,
    is_creative: header.isCreativeModeEnabled,
    has_mods: header.isModdedSave,
    parse_ms: Math.round(raw.parseMs ?? 0),
    warning_count: report.warnings.total,
    partial_count: partialBuildables + partialComponents,
  };

  return { snapshot, tables, report };
}

function isMachine(category: BuildableCategory): boolean {
  return category === 'production' || category === 'extractor' || category === 'generator';
}

/** Exported entry point, checked against the Track 0 contract. */
export const mapSave = mapSaveImpl satisfies MapSave<SaveLike, ReferenceDataset>;

