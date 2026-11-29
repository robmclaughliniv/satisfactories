import type {
  BuildableRow,
  ComponentRow,
  ConnectionState,
  EdgeRow,
  FoundationTileRow,
  SnapshotTables,
} from '@satisfactories/model';

type Category = BuildableRow['category'];

/**
 * Hand-built snapshots for unit tests. Ports are created on first use; `link` makes one edge
 * (`direction_known` defaults to true, from → to).
 */
export class SnapBuilder {
  private buildables: BuildableRow[] = [];
  private components: ComponentRow[] = [];
  private edges: EdgeRow[] = [];
  private tiles: FoundationTileRow[] = [];
  private ports = new Map<string, ComponentRow>();
  private ids = new Map<string, number>();
  private nextId = 1;
  private counters = new Map<string, number>();

  add(
    classShort: string,
    category: Category,
    opts: { recipe?: string | null; clock?: number; boost?: number; x?: number; y?: number; z?: number; name?: string } = {},
  ): string {
    const n = (this.counters.get(classShort) ?? 0) + 1;
    this.counters.set(classShort, n);
    const key = `Persistent_Level:PersistentLevel.${classShort}_${opts.name ?? String(1000 + n)}`;
    const id = this.nextId++;
    this.ids.set(key, id);
    this.buildables.push({
      id,
      snapshot_id: 't',
      key,
      class_short: classShort,
      class_path: `/Game/${classShort}`,
      category,
      x: (opts.x ?? 0) as BuildableRow['x'],
      y: (opts.y ?? 0) as BuildableRow['y'],
      z: (opts.z ?? 0) as BuildableRow['z'],
      qx: 0,
      qy: 0,
      qz: 0,
      qw: 1,
      recipe_short: opts.recipe ?? null,
      clock: (category === 'production' || category === 'extractor' ? (opts.clock ?? 1) : null) as BuildableRow['clock'],
      production_boost: category === 'production' ? (opts.boost ?? 1) : null,
      shards: null,
      partial: false,
    });
    return key;
  }

  constructor_(recipe = 'Recipe_IronPlate_C', opts: Parameters<SnapBuilder['add']>[2] = {}) {
    return this.add('Build_ConstructorMk1_C', 'production', { recipe, ...opts });
  }
  belt(opts: Parameters<SnapBuilder['add']>[2] = {}) {
    return this.add('Build_ConveyorBeltMk1_C', 'logistics', opts);
  }
  lift(opts: Parameters<SnapBuilder['add']>[2] = {}) {
    return this.add('Build_ConveyorLiftMk1_C', 'logistics', opts);
  }
  splitter() {
    return this.add('Build_ConveyorAttachmentSplitter_C', 'logistics');
  }
  merger() {
    return this.add('Build_ConveyorAttachmentMerger_C', 'logistics');
  }
  pipe() {
    return this.add('Build_PipelineMK2_C', 'logistics');
  }
  storage() {
    return this.add('Build_StorageContainerMk1_C', 'storage');
  }

  private bid(key: string) {
    const id = this.ids.get(key);
    if (id === undefined) throw new Error(`no buildable ${key}`);
    return id;
  }

  port(key: string, portName: string, kind: ComponentRow['kind'] = 'conveyor_port', state: ConnectionState | null = null): ComponentRow {
    const k = `${key}.${portName}`;
    let c = this.ports.get(k);
    if (!c) {
      c = {
        id: this.nextId++,
        snapshot_id: 't',
        key: k,
        parent_id: this.bid(key),
        class_short: kind === 'pipe_port' ? 'FGPipeConnectionComponent' : 'FGFactoryConnectionComponent',
        kind,
        port_name: portName,
        connection_state: state ?? (kind === 'conveyor_port' || kind === 'pipe_port' ? 'unconnected' : null),
      };
      this.ports.set(k, c);
      this.components.push(c);
    } else if (state) {
      c.connection_state = state;
    }
    return c;
  }

  link(
    from: string,
    fromPort: string,
    to: string,
    toPort: string,
    opts: { medium?: 'belt' | 'pipe'; known?: boolean } = {},
  ): this {
    const medium = opts.medium ?? 'belt';
    const kind = medium === 'pipe' ? 'pipe_port' : 'conveyor_port';
    const a = this.port(from, fromPort, kind, 'connected');
    const b = this.port(to, toPort, kind, 'connected');
    this.edges.push({
      snapshot_id: 't',
      from_component_id: a.id,
      to_component_id: b.id,
      from_buildable_id: a.parent_id,
      to_buildable_id: b.parent_id,
      medium,
      direction_known: opts.known ?? true,
    });
    return this;
  }

  /** Belt from `from`'s output port into `to`'s input port through one new belt actor. */
  beltBetween(from: string, fromPort: string, to: string, toPort: string): string {
    const belt = this.belt();
    this.link(from, fromPort, belt, 'ConveyorAny0').link(belt, 'ConveyorAny1', to, toPort);
    return belt;
  }

  tile(tile_x: number, tile_y: number, z_bucket: number, count: number): this {
    this.tiles.push({ snapshot_id: 't', tile_x, tile_y, z_bucket, count });
    return this;
  }

  tables(): SnapshotTables {
    return {
      buildable: [...this.buildables],
      component: [...this.components],
      edge: [...this.edges],
      foundation_tile: [...this.tiles],
    };
  }
}
