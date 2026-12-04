import { commitFactoryWithMetrics } from './resourceMetrics';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { recipeById, defaultTransportForItem } from '../data/gameData';
import { SAMPLE_WORLD } from '../data/templates';
import {
  applyBaseline,
  captureBaseline,
  createEmptyWorld,
  emptyBaseline,
  instantiateTemplate,
  parseBaseline,
  touchWorld,
  type CommandEnvelope,
  createStation,
  createVehicle,
  exportStations,
  freshId,
  reconcileLogistics,
  removeStation as removeStationFromWorld,
  recomputeVehicleRates,
  stationById,
  suggestStationName,
} from '@satisfactories/model';
import { hashWorld, type Dispatcher } from '@satisfactories/decisions-store';
import { buildBackupEnvelope, saveBackupToFile } from '../model/backup';
import { pickFile, saveBytes } from '../model/files';
import type { TransportLinkPayload } from '../audit/actions';
import {
  ACTIVE_WORLD_KEY,
  bootDecisions,
  EXPORT_FILE_TYPE,
  exportDecisions,
  getDecisions,
  GLOBAL_SCOPE,
  importDecisions,
  markExported,
  readExportInfo,
  setSaveErrorHandler,
  worldsFromDecisions,
  type ExportInfo,
} from '../decisions/runtime';
import { showDecisionsNotice } from '../decisions/notice';
import { showUndoMessage } from '../decisions/undo';
import { exportRemainder, exportableItems, itemExported, itemSupply } from './derive';
import type {
  AddExportResourceModalState,
  AddReceivingStationModalState,
  FactoryModalState,
  Factory,
  LocalInputModalState,
  MapFocus,
  MapLock,
  PickerState,
  RouteModalState,
  Screen,
  Station,
  StationEditModalState,
  StationRole,
  StationType,
  Transport,
  World,
} from '../types';
import { nextLineName } from './lineFeeds';
import { MAP_CALIBRATION } from '../map/calibration';
import { clampPinPercent } from '../map/geojson';
import { centroidPercent } from '../map/shapes';
import { splitPins } from '../fromSave/lineState';

export interface AppState {
  screen: Screen;
  worldId: string | null;
  selFactory: string | null;
  worldMenuOpen: boolean;
  statusFilter: string;
  tagFilter: string;
  hoverPin: string | null;
  hoverRoute: string | null;
  mapFocus: MapFocus;
  mapLock: MapLock;
  expandedFlow: Record<string, boolean>;
  expanded: Record<string, boolean>;
  picker: PickerState | null;
  pickerSearch: string;
  rollupFocus: string | null;
  factoriesFocus: string | null;
  favItems: string[];
  favFactories: string[];
  drillItem: string | null;
  refSel: string | null;
  refSearch: string;
  factoryModal: FactoryModalState | null;
  routeModal: RouteModalState | null;
  localInputModal: LocalInputModalState | null;
  addExportResourceModal: AddExportResourceModalState | null;
  addReceivingStationModal: AddReceivingStationModalState | null;
  stationEditModal: StationEditModalState | null;
  worlds: World[];
}

const EMPTY: Pick<AppState, 'worlds' | 'worldId' | 'favItems' | 'favFactories'> = {
  worlds: [],
  worldId: null,
  favItems: [],
  favFactories: [],
};

type PersistedSlice = Pick<AppState, 'worlds' | 'worldId' | 'favItems' | 'favFactories'>;

function normalizePersisted(persisted: {
  worlds: World[];
  worldId: string | null;
  favItems: string[];
  favFactories: string[];
}): PersistedSlice {
  const worldId = persisted.worlds.some((w) => w.id === persisted.worldId)
    ? persisted.worldId
    : persisted.worlds[0]?.id ?? null;
  return {
    worlds: persisted.worlds,
    worldId,
    favItems: persisted.favItems,
    favFactories: persisted.favFactories,
  };
}

/** Every transient UI field back to its default (after an import replaced the data). */
const RESET_UI: Partial<AppState> = {
  selFactory: null,
  worldMenuOpen: false,
  statusFilter: 'all',
  tagFilter: 'all',
  hoverPin: null,
  hoverRoute: null,
  mapFocus: null,
  mapLock: null,
  expandedFlow: {},
  expanded: {},
  picker: null,
  pickerSearch: '',
  rollupFocus: null,
  factoriesFocus: null,
  drillItem: null,
  refSel: null,
  refSearch: '',
  factoryModal: null,
  routeModal: null,
  localInputModal: null,
  addExportResourceModal: null,
  addReceivingStationModal: null,
  stationEditModal: null,
};

function initialState(): AppState {
  const persisted = EMPTY;
  return {
    screen: persisted.worldId ? 'map' : 'worlds',
    selFactory: null,
    worldMenuOpen: false,
    statusFilter: 'all',
    tagFilter: 'all',
    hoverPin: null,
    hoverRoute: null,
    mapFocus: null,
    mapLock: null,
    expandedFlow: {},
    expanded: {},
    picker: null,
    pickerSearch: '',
    rollupFocus: null,
    factoriesFocus: null,
    drillItem: null,
    refSel: null,
    refSearch: '',
    factoryModal: null,
    routeModal: null,
    localInputModal: null,
    addExportResourceModal: null,
    addReceivingStationModal: null,
    stationEditModal: null,
    ...persisted,
  };
}

export type Updater = (patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void;

/** Where the data lives: still booting, Dexie (normal), or read-only from v10 localStorage. */
export type Persistence = 'loading' | 'ready' | 'read-only';

interface StoreValue {
  st: AppState;
  up: Updater;
  world: World | null;
  /** Effective screen: world-bound screens fall back to 'worlds' when no world is active. */
  screen: Screen;
  factory: (id: string | null) => Factory | undefined;
  go: (screen: Screen) => void;
  openFactory: (id: string) => void;
  mutateWorld: (fn: (w: World) => void) => void;
  persistence: Persistence;
  /** Run commands (after flushing pending edits); on failure the store reverts to the last commit. */
  runCommands: (build: (d: Dispatcher) => CommandEnvelope[]) => Promise<boolean>;
  /** Replace the data slice and reset UI state (after an import). */
  replaceData: (slice: PersistedSlice) => void;
  /** 6.1: undo or redo the open world's last step (flushes a pending edit first). */
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
  exportInfo: ExportInfo;
  refreshExportInfo: () => void;
}

const WORLD_SCREENS: Screen[] = ['map', 'factory', 'factories', 'rollup', 'snapshot'];

/** The stock tagline of a new factory (the factory screen replaces it with save facts when linked). */
export const NEW_FACTORY_TAGLINE = 'Newly placed factory.';

const StoreCtx = createContext<StoreValue | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [st, setSt] = useState<AppState>(initialState);
  // Writes read the latest state synchronously (an edit and the dispatch that saves it
  // must see the same world), so state lives in a ref and React gets a copy.
  const stRef = useRef(st);
  const setState = useCallback((next: AppState) => {
    stRef.current = next;
    setSt(next);
  }, []);
  const [persistence, setPersistenceState] = useState<Persistence>('loading');
  const persistenceRef = useRef<Persistence>('loading');
  const setPersistence = useCallback((p: Persistence) => {
    persistenceRef.current = p;
    setPersistenceState(p);
  }, []);
  const [exportInfo, setExportInfo] = useState<ExportInfo>({ lastExportAt: null, reminderDue: false, daysSince: null });

  const up: Updater = useCallback(
    (patch) => {
      const s = stRef.current;
      setState({ ...s, ...(typeof patch === 'function' ? patch(s) : patch) });
    },
    [setState],
  );

  const refreshExportInfo = useCallback(() => {
    if (persistenceRef.current !== 'ready') return;
    readExportInfo().then(setExportInfo, () => undefined);
  }, []);

  // 5.1a: a read-only console helper for the shadow plan conversion (no UI, no writes).
  // Loaded lazily so it stays out of the first paint.
  useEffect(() => {
    import('./planShadow').then(
      (m) => m.installPlanShadowHelper(() => stRef.current),
      () => undefined,
    );
  }, []);

  // Boot: one-time migration, then load from Dexie (or read-only from v10 localStorage).
  useEffect(() => {
    let alive = true;
    bootDecisions().then(
      (r) => {
        if (!alive) return;
        const slice = normalizePersisted({
          worlds: r.worlds,
          worldId: r.activeWorldId,
          favItems: r.favItems,
          favFactories: r.favFactories,
        });
        setState({ ...stRef.current, ...slice, screen: slice.worldId ? 'map' : 'worlds' });
        setPersistence(r.mode);
        if (r.mode === 'ready') readExportInfo().then(setExportInfo, () => undefined);
      },
      (err) => {
        if (!alive) return;
        console.error('[decisions] boot failed', err);
        showDecisionsNotice({ kind: 'read-only', error: err instanceof Error ? err.message : String(err) });
        setPersistence('read-only');
      },
    );
    return () => {
      alive = false;
    };
  }, [setState, setPersistence]);

  // The open world is a UI preference, kept outside the decisions data.
  useEffect(() => {
    if (persistence === 'loading') return;
    try {
      if (st.worldId) localStorage.setItem(ACTIVE_WORLD_KEY, st.worldId);
      else localStorage.removeItem(ACTIVE_WORLD_KEY);
    } catch {
      // best-effort preference
    }
  }, [st.worldId, persistence]);

  /**
   * A write failed: show it and put the scopes it touched back to what Dexie has. Other
   * worlds keep their in-memory state, including edits still queued for them.
   */
  const revertToCommitted = useCallback(
    (err: unknown, scopes: string[]) => {
      const { repo, dispatcher } = getDecisions();
      dispatcher.discardPending(scopes);
      const loaded = repo.current();
      const committed = new Map(worldsFromDecisions(loaded).map((w) => [w.id, w]));
      const s = stRef.current;
      const touched = new Set(scopes);
      const worlds = s.worlds.flatMap((w) => {
        if (!touched.has(w.id)) return [w];
        const c = committed.get(w.id);
        return c ? [c] : [];
      });
      for (const id of touched) {
        const c = committed.get(id);
        if (c && !worlds.some((w) => w.id === id)) worlds.push(c);
      }
      const global = touched.has(GLOBAL_SCOPE);
      setState({
        ...s,
        worlds,
        worldId: worlds.some((w) => w.id === s.worldId) ? s.worldId : worlds[0]?.id ?? null,
        favItems: global ? loaded.favorites.items : s.favItems,
        favFactories: global ? loaded.favorites.factories : s.favFactories,
      });
      const message = err instanceof Error ? err.message : String(err);
      console.error('[decisions] write failed', err);
      showDecisionsNotice({ kind: 'save-error', message });
    },
    [setState],
  );

  useEffect(() => {
    setSaveErrorHandler((err, worldId) => revertToCommitted(err, [worldId]));
    return () => setSaveErrorHandler(null);
  }, [revertToCommitted]);

  const runCommands = useCallback(
    async (build: (d: Dispatcher) => CommandEnvelope[]) => {
      if (persistenceRef.current !== 'ready') return false;
      const { dispatcher } = getDecisions();
      let commands: CommandEnvelope[] = [];
      try {
        commands = build(dispatcher);
        await dispatcher.dispatchMany(commands);
        return true;
      } catch (err) {
        revertToCommitted(err, [...new Set(commands.map((c) => c.world_id))]);
        return false;
      }
    },
    [revertToCommitted],
  );

  /**
   * Put the screens back in step with what is committed for one world (after undo/redo): the
   * world itself, and any selection, lock or picker that pointed at a factory that's gone.
   */
  const showCommittedWorld = useCallback(
    (worldId: string) => {
      const w = getDecisions().repo.currentWorld(worldId)?.manual_world?.data as World | undefined;
      if (!w) return;
      const s = stRef.current;
      const has = (id: string | null | undefined) => !!id && w.factories.some((f) => f.id === id);
      const active = s.worldId === worldId;
      const lostFactory = active && !!s.selFactory && !has(s.selFactory);
      setState({
        ...s,
        worlds: s.worlds.map((x) => (x.id === worldId ? w : x)),
        ...(active
          ? {
              selFactory: lostFactory ? null : s.selFactory,
              screen: lostFactory && s.screen === 'factory' ? ('map' as Screen) : s.screen,
              mapLock: s.mapLock && !has(s.mapLock.id) ? null : s.mapLock,
              mapFocus: s.mapFocus?.type === 'factory' && !has(s.mapFocus.id) ? null : s.mapFocus,
              picker: s.picker && !has(s.picker.factoryId) ? null : s.picker,
            }
          : {}),
      });
    },
    [setState],
  );

  const undoRedo = useCallback(
    async (direction: 'undo' | 'redo') => {
      if (persistenceRef.current !== 'ready') return false;
      const worldId = stRef.current.worldId;
      if (!worldId) return false;
      const { repo, dispatcher, history } = getDecisions();
      if (history.busy) return false;
      try {
        // A pending (coalesced) edit becomes the newest step, so Undo takes it back; and wait for
        // writes already in flight, so the history check sees everything this tab has done.
        await dispatcher.flushAll();
      } catch (err) {
        revertToCommitted(err, [worldId]);
        return false;
      }
      const deps = { currentWorld: repo.currentWorld, dispatch: dispatcher.dispatch, envelope: dispatcher.envelope };
      const r = direction === 'undo' ? await history.undo(worldId, deps) : await history.redo(worldId, deps);
      if (r.ok) {
        showCommittedWorld(worldId);
        showUndoMessage(`${direction === 'undo' ? 'Undid' : 'Redid'}: ${r.label}`);
        return true;
      }
      if (r.reason === 'changed') {
        showUndoMessage(`Can't ${direction} "${r.label}": this world changed since, so its undo history was cleared.`, 'warn');
      } else if (r.reason === 'failed') {
        revertToCommitted(r.error, [worldId]);
      }
      return false;
    },
    [revertToCommitted, showCommittedWorld],
  );
  const undo = useCallback(() => undoRedo('undo'), [undoRedo]);
  const redo = useCallback(() => undoRedo('redo'), [undoRedo]);

  const replaceData = useCallback(
    (slice: PersistedSlice) => {
      const next = normalizePersisted(slice);
      setState({
        ...stRef.current,
        ...RESET_UI,
        ...next,
        screen: next.worldId ? 'map' : 'worlds',
      });
    },
    [setState],
  );

  const world = st.worlds.find((w) => w.id === st.worldId) ?? null;
  const screen: Screen = !world && WORLD_SCREENS.includes(st.screen) ? 'worlds' : st.screen;

  const factory = useCallback(
    (id: string | null) => (id && world ? world.factories.find((f) => f.id === id) : undefined),
    [world],
  );

  const go = useCallback(
    (screen: Screen) =>
      up({
        screen,
        worldMenuOpen: false,
        drillItem: null,
        factoriesFocus: null,
        ...(screen !== 'map' ? { mapLock: null } : {}),
      }),
    [up],
  );

  const openFactory = useCallback(
    (id: string) => up({ screen: 'factory', selFactory: id, worldMenuOpen: false }),
    [up],
  );

  /**
   * Clone the current world, apply a mutation, commit to memory, and queue a
   * `legacyMutation` (coalesced per world) for Dexie. No-op when no world is active, and
   * while the app is read-only.
   */
  const mutateWorld = useCallback(
    (fn: (w: World) => void) => {
      if (persistenceRef.current !== 'ready') return;
      const s = stRef.current;
      const i = s.worlds.findIndex((x) => x.id === s.worldId);
      if (i < 0) return;
      const before = s.worlds[i];
      const after: World = JSON.parse(JSON.stringify(before));
      fn(after);
      touchWorld(after);
      const worlds = s.worlds.slice();
      worlds[i] = after;
      setState({ ...s, worlds });
      getDecisions().dispatcher.legacy(after.id, before, after, 'edit');
    },
    [setState],
  );

  const value = useMemo(
    () => ({
      st,
      up,
      world,
      screen,
      factory,
      go,
      openFactory,
      mutateWorld,
      persistence,
      runCommands,
      replaceData,
      undo,
      redo,
      exportInfo,
      refreshExportInfo,
    }),
    [st, up, world, screen, factory, go, openFactory, mutateWorld, persistence, runCommands, replaceData, undo, redo, exportInfo, refreshExportInfo],
  );

  return <StoreCtx.Provider value={value}>{children}</StoreCtx.Provider>;
}

export function useStore(): StoreValue {
  const v = useContext(StoreCtx);
  if (!v) throw new Error('useStore outside provider');
  return v;
}

/** For screens only rendered when a world is active (map, factory, rollup). */
export function useWorld(): World {
  const { world } = useStore();
  if (!world) throw new Error('useWorld with no active world');
  return world;
}

// ---------- higher-level actions (used across screens) ----------

export function useActions() {
  const { st, up, world, mutateWorld, openFactory, persistence, runCommands, replaceData, refreshExportInfo } = useStore();
  const ready = persistence === 'ready';

  const setRowCount = (fid: string, sid: string, rid: string, val: string) => {
    const v = Math.max(0, parseInt(val) || 0);
    mutateWorld((w) => {
      const r = w.factories.find((f) => f.id === fid)?.sections.find((s) => s.id === sid)?.rows.find((x) => x.id === rid);
      if (r) r.count = v;
    });
  };

  const removeRow = (fid: string, sid: string, rid: string) => {
    const f = world?.factories.find(f => f.id === fid);
    const connections = f?.sections.flatMap(s => s.rows).reduce((n,r) => n + r.allocations.filter(a => a.kind === 'line' && a.targetId === rid).length + (r.id === rid ? r.allocations.length : 0), 0) || 0;
    if (connections && !window.confirm(`Delete this production line and remove its ${connections} allocation(s)?`)) return;
    mutateWorld(w => {
      const factory = w.factories.find(f => f.id === fid);
      factory?.sections.forEach(s => {
        s.rows = s.rows.filter(r => r.id !== rid);
        s.rows.forEach(r => { r.allocations = r.allocations.filter(a => a.kind !== 'line' || a.targetId !== rid); });
      });
    });
  };

  const addSection = (fid: string) => {
    mutateWorld((w) => {
      const f = w.factories.find((x) => x.id === fid);
      if (f) f.sections.push({ id: 's_' + Date.now(), name: 'New category', rows: [] });
    });
  };

  const renameSection = (fid: string, sid: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    mutateWorld((w) => {
      const s = w.factories.find((f) => f.id === fid)?.sections.find((x) => x.id === sid);
      if (s) s.name = trimmed;
    });
  };

  const removeSection = (fid: string, sid: string) => {
    const factory = world?.factories.find((f) => f.id === fid);
    const section = factory?.sections.find((s) => s.id === sid);
    if (!section) return;
    if (section.rows.length > 0 && !window.confirm(`Remove category "${section.name}"? Its production lines and connections will move to Uncategorized.`)) return;
    const rowIds = new Set<string>();
    mutateWorld(w => {
      const f = w.factories.find(x => x.id === fid);
      if (!f) return;
      if (section.rows.length) {
        let target = f.sections.find(s => s.id !== sid && s.name === 'Uncategorized');
        if (!target) { target = { id: freshId('category'), name: 'Uncategorized', rows: [] }; f.sections.push(target); }
        target.rows.push(...f.sections.find(s => s.id === sid)!.rows);
      }
      f.sections = f.sections.filter(s => s.id !== sid);
    });
    up((s) => {
      const expanded = { ...s.expanded };
      rowIds.forEach((id) => delete expanded[id]);
      return { expanded };
    });
  };

  const openRecipePicker = (mode: 'add' | 'edit', fid: string, sid: string, rid: string | null) => {
    up({ picker: { mode, factoryId: fid, sectionId: sid, rowId: rid }, pickerSearch: '' });
  };

  const pickRecipe = (recipeId: string) => {
    const pk = st.picker;
    if (!pk) return;
    if (pk.mode === 'edit') {
      mutateWorld((w) => {
        const r = w.factories.find((f) => f.id === pk.factoryId)?.sections.find((s) => s.id === pk.sectionId)?.rows.find((x) => x.id === pk.rowId);
        if (r) {
          r.recipeId = recipeId;
          const recipe = recipeById(recipeId);
          const factory = w.factories.find(f => f.id === pk.factoryId)!;
          factory.sections.forEach(s => s.rows.forEach(line => {
            line.allocations = line.allocations.map(a => {
              if ((line.id === r.id && !recipe?.outputs.some(o => o.item === a.item)) ||
                  (a.kind === 'line' && a.targetId === r.id && !recipe?.inputs.some(i => i.item === a.item))) {
                return {...a, reviewFor: a.kind === 'line' ? 'line' as const : 'factory' as const, kind: 'review' as const};
              }
              return a;
            });
          }));
          r.sources = r.sources.filter(source => recipe?.inputs.some(i => i.item === (source.kind === 'import' ? source.item : factory.localInputs.find(li => li.id === source.localInputId)?.item)));
        }
      });
      up({ picker: null, pickerSearch: '' });
    } else {
      const newId = freshId('line');
      mutateWorld((w) => {
        const s = w.factories.find((f) => f.id === pk.factoryId)?.sections.find((x) => x.id === pk.sectionId);
        if (s) s.rows.push({ id: newId, name: nextLineName(w.factories.find(f => f.id === pk.factoryId)!, recipeId), allocations: [], recipeId, count: 1, destinations: [], sources: [] });
      });
      up({ picker: { mode: 'edit', factoryId: pk.factoryId, sectionId: pk.sectionId, rowId: newId }, pickerSearch: '' });
    }
  };

  const resetFactory = (fid: string) => {
    mutateWorld((w) => {
      const f = w.factories.find((x) => x.id === fid);
      if (f) applyBaseline(f, w, parseBaseline(f.baseline));
    });
  };

  const commitFactory = (fid: string) => {
    mutateWorld((w) => {
      const f = w.factories.find((x) => x.id === fid);
      if (f) commitFactoryWithMetrics(w, fid);
    });
  };

  const openCreateFactory = () => {
    up({ factoryModal: { name: '', color: '#F5882E', status: 'planned', tagline: '', tier: 'Mid-sized Factory', tags: '', cover: '' } });
  };

  /**
   * Phase 2.2: "Draw new factory" finished an outline; name it next. Drawn over a linked save's
   * machines, it starts as Operational: it's already built (Rob's feedback, Dec 1).
   */
  const openCreateFactoryWithShape = (polygon: { x: number; y: number }[], opts: { overSave?: boolean } = {}) => {
    up({
      factoryModal: {
        shape: { polygon, overSave: !!opts.overSave },
        name: '',
        color: '#F5882E',
        status: opts.overSave ? 'operational' : 'planned',
        tagline: '',
        tier: 'Mid-sized Factory',
        tags: '',
        cover: '',
      },
    });
  };

  const openEditFactory = (f: Factory) => {
    up({ factoryModal: {
      factoryId: f.id,
      name: f.name,
      color: f.color,
      status: f.status,
      tier: f.tier,
      tagline: f.tagline,
      tags: f.tags.join(', '),
      cover: f.cover ?? '',
    } });
  };

  const saveFactory = () => {
    const m = st.factoryModal;
    if (!m || !m.name.trim()) return;
    const metadata = {
      name: m.name.trim(),
      color: m.color,
      status: m.status,
      tier: m.tier || 'Mid-sized Factory',
      tagline: m.tagline,
      tags: m.tags.split(',').map((t) => t.trim()).filter(Boolean),
      cover: m.cover,
    };
    if (m.factoryId) {
      mutateWorld((w) => {
        const f = w.factories.find((x) => x.id === m.factoryId);
        if (f) Object.assign(f, metadata);
      });
      up({ factoryModal: null });
      return;
    }
    const id = 'f_' + Date.now();
    // Phase 2.2: a factory drawn on the map gets its pin at the outline's centre (still stored as
    // percent, D-P2a) and stays on the map, selected, so its members show straight away.
    const shape = m.shape && m.shape.polygon.length >= 3 ? m.shape.polygon : null;
    const pin = shape ? clampPinPercent(centroidPercent(MAP_CALIBRATION, shape)) : null;
    mutateWorld((w) => {
      w.factories.push({
        ...metadata,
        id,
        // A factory drawn over a save describes itself from its machines (factory screen).
        tagline: metadata.tagline || (shape && m.shape?.overSave ? '' : NEW_FACTORY_TAGLINE),
        x: pin ? Math.round(pin.x * 100) / 100 : 45 + (Math.random() * 10 - 5),
        y: pin ? Math.round(pin.y * 100) / 100 : 45 + (Math.random() * 10 - 5),
        sections: [],
        localInputs: [],
        importOrder: [],
        exportOrder: [],
        stationSeq: 0,
        baseline: emptyBaseline(),
      });
    });
    if (shape && world) {
      const worldId = world.id;
      // The create (a coalesced legacyMutation) is flushed first, so the factory row exists.
      void runCommands((d) => [d.envelope('drawFactoryShape', worldId, { factory_id: id, points: shape })]);
      up({ factoryModal: null, mapLock: { type: 'factory', id }, mapFocus: { type: 'factory', id } });
      return;
    }
    up({ factoryModal: null, screen: 'factory', selFactory: id });
  };

  // ---- Phase 2.2: factory shapes and membership (decisions commands; the snapshot is never written)
  const shapeCommand = (build: (d: Dispatcher, worldId: string) => CommandEnvelope[]) => {
    if (!world) return Promise.resolve(false);
    const worldId = world.id;
    return runCommands((d) => build(d, worldId));
  };
  const drawShape = (fid: string, points: { x: number; y: number }[]) =>
    shapeCommand((d, wid) => [d.envelope('drawFactoryShape', wid, { factory_id: fid, points })]);
  const editShape = (fid: string, points: { x: number; y: number }[]) =>
    shapeCommand((d, wid) => [d.envelope('editFactoryShape', wid, { factory_id: fid, points })]);
  const clearShape = (fid: string) => shapeCommand((d, wid) => [d.envelope('clearFactoryShape', wid, { factory_id: fid })]);
  const includeMachine = (fid: string, key: string) =>
    shapeCommand((d, wid) => [d.envelope('includeMachine', wid, { id: freshId('mo'), factory_id: fid, machine_key: key })]);
  const excludeMachine = (fid: string, key: string) =>
    shapeCommand((d, wid) => [d.envelope('excludeMachine', wid, { id: freshId('mo'), factory_id: fid, machine_key: key })]);
  const clearMachineOverride = (fid: string, key: string) =>
    shapeCommand((d, wid) => [d.envelope('clearMachineOverride', wid, { factory_id: fid, machine_key: key })]);
  const setFloorSettings = (
    fid: string,
    floorSettings: { mode: 'auto' } | { mode: 'manual'; base_z_cm: number; floor_height_cm: number },
  ) => shapeCommand((d, wid) => [d.envelope('setFloorSettings', wid, { factory_id: fid, floor_settings: floorSettings })]);
  /** "Move pin to shape center": the outline's centroid as stored percent, through `movePin`. */
  const movePinToShapeCenter = (fid: string, polygon: { x: number; y: number }[]) => {
    if (polygon.length < 3) return;
    const p = clampPinPercent(centroidPercent(MAP_CALIBRATION, polygon));
    movePin(fid, p.x, p.y);
  };

  // ---- Phase 3 track 1b: confirmed lines, belt links, storage roles (decisions commands only) --
  const confirmLine = (p: {
    factory_id: string;
    suggestion_fingerprint: string;
    name: string;
    section_label: string;
    member_keys: string[];
    signature: { recipe_short: string; input_endpoints: string[]; output_endpoints: string[] };
  }) => shapeCommand((d, wid) => [d.envelope('confirmLine', wid, { id: freshId('ln'), notes: '', ...p })]);
  const renameLine = (lineId: string, name: string) =>
    shapeCommand((d, wid) => [d.envelope('renameLine', wid, { line_id: lineId, name })]);
  const archiveLine = (lineId: string) => shapeCommand((d, wid) => [d.envelope('archiveLine', wid, { line_id: lineId })]);
  // Splits pin each part with line overrides (see `splitPins`), so a split inside one manifold sticks.
  const splitLine = (lineId: string, keysA: string[], keysB: string[]) =>
    shapeCommand((d, wid) => {
      const idA = freshId('ln');
      const idB = freshId('ln');
      return [
        d.envelope('splitLine', wid, { line_id: lineId, id_a: idA, id_b: idB, keys_a: keysA, keys_b: keysB }),
        ...splitPins(idA, keysA, idB, keysB).map((o) =>
          d.envelope(o.kind === 'assign' ? 'assignMachineToLine' : 'removeMachineFromLine', wid, { id: freshId('lo'), machine_key: o.machine_key, line_id: o.line_id }),
        ),
      ];
    });
  /** `keepKeys`: every machine the merged line should hold; assigning them to the keeper replaces any exclude a split left. */
  const mergeLines = (lineIds: string[], keepKeys: string[] = []) =>
    shapeCommand((d, wid) => [
      d.envelope('mergeLines', wid, { line_ids: lineIds }),
      ...keepKeys.map((k) => d.envelope('assignMachineToLine', wid, { id: freshId('lo'), machine_key: k, line_id: lineIds[0] })),
    ]);
  const assignMachineToLine = (lineId: string, key: string) =>
    shapeCommand((d, wid) => [d.envelope('assignMachineToLine', wid, { id: freshId('lo'), machine_key: key, line_id: lineId })]);
  const removeMachineFromLine = (lineId: string, key: string) =>
    shapeCommand((d, wid) => [d.envelope('removeMachineFromLine', wid, { id: freshId('lo'), machine_key: key, line_id: lineId })]);
  const confirmLink = (p: { suggestion_fingerprint: string; from_line: string; to_line: string; item_short: string; medium: 'belt' | 'pipe' }) =>
    shapeCommand((d, wid) => [
      d.envelope('confirmLink', wid, {
        id: freshId('lk'),
        suggestion_fingerprint: p.suggestion_fingerprint,
        from: { kind: 'line', id: p.from_line },
        to: { kind: 'line', id: p.to_line },
        item_short: p.item_short,
        medium: p.medium,
        via_vehicle_key: null,
        rate_override: null,
      }),
    ]);
  /**
   * Reject a suggested link. `rejectLink` only flips an existing row, so a suggestion that was never
   * confirmed gets a row first (confirm then reject, in one batch) and stays rejected.
   */
  const rejectLink = (p: { link_id?: string | null; suggestion_fingerprint: string; from_line: string; to_line: string; item_short: string; medium: 'belt' | 'pipe' }) =>
    shapeCommand((d, wid) => {
      if (p.link_id) return [d.envelope('rejectLink', wid, { link_id: p.link_id })];
      const id = freshId('lk');
      return [
        d.envelope('confirmLink', wid, {
          id,
          suggestion_fingerprint: p.suggestion_fingerprint,
          from: { kind: 'line', id: p.from_line },
          to: { kind: 'line', id: p.to_line },
          item_short: p.item_short,
          medium: p.medium,
          via_vehicle_key: null,
          rate_override: null,
        }),
        d.envelope('rejectLink', wid, { link_id: id }),
      ];
    });
  // ---- Phase 4.1: train, truck and drone links (factory or station ends) -----------------------
  const transportLinkEnvelope = (d: Dispatcher, wid: string, id: string, p: TransportLinkPayload) =>
    d.envelope('confirmLink', wid, {
      id,
      suggestion_fingerprint: p.suggestion_fingerprint,
      from: p.from,
      to: p.to,
      item_short: p.item_short,
      medium: p.medium,
      via_vehicle_key: p.via_vehicle_key,
      rate_override: null,
    });
  const confirmTransportLink = (p: TransportLinkPayload) => shapeCommand((d, wid) => [transportLinkEnvelope(d, wid, freshId('lk'), p)]);
  const confirmTransportLinks = (ps: TransportLinkPayload[]) =>
    ps.length ? shapeCommand((d, wid) => ps.map((p) => transportLinkEnvelope(d, wid, freshId('lk'), p))) : Promise.resolve(true);
  /** Same as `rejectLink`: a route never confirmed gets a row first, then is rejected. */
  const rejectTransportLink = (p: TransportLinkPayload & { link_id?: string | null }) =>
    shapeCommand((d, wid) => {
      if (p.link_id) return [d.envelope('rejectLink', wid, { link_id: p.link_id })];
      const id = freshId('lk');
      return [transportLinkEnvelope(d, wid, id, p), d.envelope('rejectLink', wid, { link_id: id })];
    });
  const setStorageRole = (key: string, role: 'pass_through' | 'endpoint') =>
    shapeCommand((d, wid) => [d.envelope('setStorageRole', wid, { id: freshId('sr'), machine_key: key, role })]);
  // ---- Phase 3 track 1c: audit tray one-tap actions (several machines in one batch) -----------
  const assignMachinesToLine = (lineId: string, keys: string[]) =>
    shapeCommand((d, wid) => keys.map((k) => d.envelope('assignMachineToLine', wid, { id: freshId('lo'), machine_key: k, line_id: lineId })));
  const clearMachineOverrides = (fid: string, keys: string[]) =>
    shapeCommand((d, wid) => keys.map((k) => d.envelope('clearMachineOverride', wid, { factory_id: fid, machine_key: k })));
  const dismissAuditItem = (fingerprint: string) =>
    shapeCommand((d, wid) => [d.envelope('dismissAuditItem', wid, { id: freshId('ad'), fingerprint })]);
  // Review tray "Accept all": every payload in one batch (one transaction), so the tray never shows
  // half a group accepted. An empty list writes nothing.
  const confirmLines = (ps: Parameters<typeof confirmLine>[0][]) =>
    ps.length ? shapeCommand((d, wid) => ps.map((p) => d.envelope('confirmLine', wid, { id: freshId('ln'), notes: '', ...p }))) : Promise.resolve(true);
  const confirmLinks = (ps: Parameters<typeof confirmLink>[0][]) =>
    ps.length
      ? shapeCommand((d, wid) =>
          ps.map((p) =>
            d.envelope('confirmLink', wid, {
              id: freshId('lk'),
              suggestion_fingerprint: p.suggestion_fingerprint,
              from: { kind: 'line', id: p.from_line },
              to: { kind: 'line', id: p.to_line },
              item_short: p.item_short,
              medium: p.medium,
              via_vehicle_key: null,
              rate_override: null,
            }),
          ),
        )
      : Promise.resolve(true);

  // ---- Phase 3 track 1d: drafts (any world, from the Worlds screen) ---------------------------
  const saveDraft = (worldId: string, name: string, basedOnSnapshot: string | null) => {
    const trimmed = name.trim();
    if (!trimmed) return Promise.resolve(false);
    return runCommands((d) => [d.envelope('saveDraft', worldId, { id: freshId('dr'), name: trimmed, based_on_snapshot: basedOnSnapshot })]);
  };
  const deleteDraft = (worldId: string, draftId: string) => runCommands((d) => [d.envelope('deleteDraft', worldId, { draft_id: draftId })]);
  /** Restores the draft, then puts the world the screens show back in step with what was restored. */
  const restoreDraft = async (worldId: string, draftId: string) => {
    const ok = await runCommands((d) => [d.envelope('restoreDraft', worldId, { draft_id: draftId })]);
    if (!ok) return false;
    const restored = worldsFromDecisions(getDecisions().repo.current()).find((w) => w.id === worldId);
    if (restored) {
      up((s) => ({
        worlds: s.worlds.map((w) => (w.id === worldId ? restored : w)),
        selFactory: s.worldId === worldId && s.selFactory && !restored.factories.some((f) => f.id === s.selFactory) ? null : s.selFactory,
      }));
    }
    return true;
  };

  const openRoute = (editingId?: string, opts?: { readOnly?: boolean }) => {
    if (!world) return;
    if (editingId) {
      const r = world.routes.find((x) => x.id === editingId);
      if (r) {
        up({
          routeModal: {
            from: r.from,
            to: r.to,
            item: r.item,
            rate: r.rate,
            t: r.t,
            editingId,
            readOnly: !!opts?.readOnly,
          },
        });
        return;
      }
    }
    const facs = world.factories;
    if (facs.length < 2) return;
    up({
      routeModal: {
        from: facs[0].id,
        to: facs[1].id,
        item: 'Iron Rod',
        rate: 60,
        t: 'Belt',
        readOnly: false,
      },
    });
  };

  const openAddExportResource = (factoryId: string) => {
    if (!world) return;
    const factory = world.factories.find((f) => f.id === factoryId);
    if (!factory) return;
    const options = exportableItems(world, factory).filter((o) => !(factory.exportOrder ?? []).includes(o.item));
    if (!options.length) return;
    up({
      addExportResourceModal: {
        factoryId,
        item: options[0].item,
      },
    });
  };

  const saveAddExportResource = () => {
    const m = st.addExportResourceModal;
    if (!m || !world) return;
    mutateWorld((w) => {
      const factory = w.factories.find((f) => f.id === m.factoryId);
      if (!factory) return;
      if (!factory.exportOrder.includes(m.item)) {
        factory.exportOrder = [...(factory.exportOrder ?? []), m.item];
      }
    });
    up({ addExportResourceModal: null });
  };

  const removeExportResource = (factoryId: string, item: string) => {
    if (!world) return;
    const hasStations = exportStations(world, factoryId, item).length > 0;
    const hasRoutes = world.routes.some((r) => r.from === factoryId && r.item === item);
    const hasAllocations = world.factories.find(f => f.id === factoryId)?.sections.some(s => s.rows.some(r => r.allocations.some(a => a.kind === 'factory' && a.item === item)));
    if (hasStations || hasRoutes || hasAllocations) {
      if (!window.confirm(`Remove ${item} export allocations and their stations and routes?`)) return;
    }

    mutateWorld((w) => {
      const factory = w.factories.find((f) => f.id === factoryId);
      if (!factory) return;
      factory.exportOrder = (factory.exportOrder ?? []).filter((x) => x !== item);
      factory.sections.forEach(s => s.rows.forEach(r => { r.allocations = r.allocations.filter(a => a.kind !== 'factory' || a.item !== item); }));
      exportStations(w, factoryId, item).forEach((station) => removeStationFromWorld(w, station.id));
      w.routes = w.routes.filter((r) => !(r.from === factoryId && r.item === item));
    });
  };

  const openAddReceivingStation = (factoryId: string) => {
    if (!world) return;
    const factory = world.factories.find((f) => f.id === factoryId);
    if (!factory) return;
    up({
      addReceivingStationModal: {
        factoryId,
        item: (factory.importOrder ?? [])[0] || 'Iron Ore',
      },
    });
  };

  const confirmAddReceivingStation = () => {
    const m = st.addReceivingStationModal;
    if (!m || !world) return;
    up({ addReceivingStationModal: null });
    openStationCreate(m.factoryId, m.item, 'import');
  };

  const openStationCreate = (factoryId: string, resourceId: string, role: StationRole) => {
    if (!world) return;
    const factory = world.factories.find((f) => f.id === factoryId);
    if (!factory) return;
    const headroom = role === 'export' ? Math.max(0, exportRemainder(world, factory, resourceId)) : 0;
    up({
      stationEditModal: {
        factoryId,
        stationId: null,
        resourceId,
        role,
        name: suggestStationName(factory, resourceId),
        type: 'train',
        totalRate: headroom || 60,
        vehicles: [],
      },
    });
  };

  const openStationEdit = (factoryId: string, stationId: string) => {
    if (!world) return;
    const station = stationById(world, stationId);
    if (!station || station.homeFactoryId !== factoryId) return;
    up({
      stationEditModal: {
        factoryId,
        stationId,
        resourceId: station.resourceId,
        role: station.role,
        name: station.name,
        type: station.type,
        totalRate: station.totalRate,
        vehicles: station.vehicles.map((v) => ({
          id: v.id,
          destinationStationId: v.destinationStationId,
        })),
      },
    });
  };

  const updateStationModal = (patch: Partial<StationEditModalState>) => {
    const m = st.stationEditModal;
    if (!m) return;
    up({ stationEditModal: { ...m, ...patch } });
  };

  const addStationVehicleDraft = () => {
    const m = st.stationEditModal;
    if (!m || m.role !== 'export') return;
    up({
      stationEditModal: {
        ...m,
        vehicles: [...m.vehicles, { id: freshId('vh'), destinationStationId: null }],
      },
    });
  };

  const removeStationVehicleDraft = (vehicleId: string) => {
    const m = st.stationEditModal;
    if (!m) return;
    up({
      stationEditModal: {
        ...m,
        vehicles: m.vehicles.filter((v) => v.id !== vehicleId),
      },
    });
  };

  const setStationVehicleDestinationDraft = (vehicleId: string, destinationStationId: string | null) => {
    const m = st.stationEditModal;
    if (!m) return;
    up({
      stationEditModal: {
        ...m,
        vehicles: m.vehicles.map((v) => (v.id === vehicleId ? { ...v, destinationStationId } : v)),
      },
    });
  };

  function isValidDestination(
    w: World,
    exportFactoryId: string,
    resourceId: string,
    type: StationType,
    destStationId: string | null,
  ): boolean {
    if (!destStationId) return true;
    const dest = stationById(w, destStationId);
    return !!(
      dest &&
      dest.role === 'import' &&
      dest.type === type &&
      dest.resourceId === resourceId &&
      dest.homeFactoryId !== exportFactoryId
    );
  }

  const saveStation = () => {
    const m = st.stationEditModal;
    if (!m || !world) return;
    const name = m.name.trim();
    if (!name) return;
    const factory = world.factories.find((f) => f.id === m.factoryId);
    let maxRate = factory && m.role === 'export' ? Math.max(0, exportRemainder(world, factory, m.resourceId)) : Infinity;
    if (!m.stationId && factory && m.role === 'export') {
      /* create: headroom already excludes nothing new */
    } else if (m.stationId && factory && m.role === 'export') {
      const existing = stationById(world, m.stationId);
      if (existing) maxRate += existing.totalRate;
    }
    const totalRate =
      m.role === 'import' ? 0 : Math.min(Math.max(0, parseFloat(String(m.totalRate)) || 0), maxRate);

    mutateWorld((w) => {
      const factory = w.factories.find((f) => f.id === m.factoryId);
      if (!factory) return;

      const applyVehicles = (station: Station) => {
        if (station.role !== 'export') return;
        const nextVehicles = m.vehicles.map((draft) => {
          const existing = station.vehicles.find((v) => v.id === draft.id);
          const vehicle = existing ?? createVehicle(station.type, null);
          if (!existing) vehicle.id = draft.id;
          vehicle.destinationStationId = isValidDestination(
            w,
            station.homeFactoryId,
            station.resourceId,
            station.type,
            draft.destinationStationId,
          )
            ? draft.destinationStationId
            : null;
          if (draft.destinationStationId && vehicle.destinationStationId) {
            const dest = stationById(w, vehicle.destinationStationId);
            const destFac = dest ? w.factories.find((f) => f.id === dest.homeFactoryId) : undefined;
            if (destFac && !destFac.importOrder.includes(station.resourceId)) {
              destFac.importOrder = [...(destFac.importOrder ?? []), station.resourceId];
            }
          }
          return vehicle;
        });
        station.vehicles = nextVehicles;
        recomputeVehicleRates(station);
      };

      if (m.stationId) {
        const station = stationById(w, m.stationId);
        if (!station) return;
        station.name = name;
        if (station.role === 'export' && station.vehicles.length === 0 && m.vehicles.length === 0) {
          station.type = m.type;
        }
        station.totalRate = station.role === 'import' ? 0 : totalRate;
        applyVehicles(station);
      } else {
        const vehicles =
          m.role === 'export'
            ? m.vehicles.map((draft) => {
                const vehicle = createVehicle(m.type, null);
                vehicle.id = draft.id;
                vehicle.destinationStationId = isValidDestination(
                  w,
                  m.factoryId,
                  m.resourceId,
                  m.type,
                  draft.destinationStationId,
                )
                  ? draft.destinationStationId
                  : null;
                if (vehicle.destinationStationId) {
                  const dest = stationById(w, vehicle.destinationStationId);
                  const destFac = dest ? w.factories.find((f) => f.id === dest.homeFactoryId) : undefined;
                  if (destFac && !destFac.importOrder.includes(m.resourceId)) {
                    destFac.importOrder = [...(destFac.importOrder ?? []), m.resourceId];
                  }
                }
                return vehicle;
              })
            : [];
        const station = createStation(w, factory, {
          name,
          resourceId: m.resourceId,
          type: m.type,
          role: m.role,
          totalRate: m.role === 'import' ? 0 : totalRate,
          vehicles,
        });
        recomputeVehicleRates(station);
        if (m.role === 'export' && !factory.exportOrder.includes(m.resourceId)) {
          factory.exportOrder = [...(factory.exportOrder ?? []), m.resourceId];
        }
        if (m.role === 'import' && !factory.importOrder.includes(m.resourceId)) {
          factory.importOrder = [...(factory.importOrder ?? []), m.resourceId];
        }
      }
      reconcileLogistics(w);
    });
    up({ stationEditModal: null });
  };

  const removeStation = (stationId: string) => {
    mutateWorld((w) => {
      removeStationFromWorld(w, stationId);
    });
    up({ stationEditModal: null });
  };

  const addFlowLeg = (item: string, dir: 'export' | 'import', factoryId: string) => {
    if (!world) return;
    const facs = world.factories;
    const other = facs.find((x) => x.id !== factoryId);
    const partner = other ? other.id : factoryId;
    const t = defaultTransportForItem(item);
    let rate = 60;
    if (dir === 'export') {
      const fromFac = facs.find((x) => x.id === factoryId);
      if (fromFac) {
        const left = exportRemainder(world, fromFac, item);
        rate = Math.max(0, Math.min(60, left));
      }
    }
    const modal: RouteModalState =
      dir === 'export'
        ? { from: factoryId, to: partner, item, rate, t, readOnly: false }
        : { from: partner, to: factoryId, item, rate, t, readOnly: false };
    up({ routeModal: modal });
  };

  const saveRoute = () => {
    const m = st.routeModal;
    if (!m || m.readOnly || !m.from || !m.to || m.from === m.to) return;
    let rate = Math.max(0, parseFloat(String(m.rate)) || 0);
    mutateWorld((w) => {
      const fromFac = w.factories.find((x) => x.id === m.from);
      if (fromFac) {
        const supply = itemSupply(w, fromFac, m.item);
        let otherExports = itemExported(w, fromFac, m.item);
        if (m.editingId) {
          const existing = w.routes.find((x) => x.id === m.editingId);
          if (existing && existing.from === m.from && existing.item === m.item) {
            otherExports -= existing.rate;
          }
        }
        const maxRate = Math.max(0, supply - otherExports);
        rate = Math.min(rate, maxRate);
      }
      const routeTransport = (m.t === 'Pipe' ? 'Pipe' : 'Belt') as Transport;
      if (m.editingId) {
        const r = w.routes.find((x) => x.id === m.editingId);
        if (r) {
          r.from = m.from;
          r.to = m.to;
          r.item = m.item;
          r.rate = rate;
          r.t = routeTransport;
        }
      } else {
        w.routes.push({
          id: 'rt_' + Date.now(),
          from: m.from,
          to: m.to,
          item: m.item,
          rate,
          t: routeTransport,
        });
      }
    });
    up({ routeModal: null });
  };

  const removeRoute = (routeId: string) => {
    mutateWorld((w) => {
      w.routes = w.routes.filter((x) => x.id !== routeId);
    });
    up({ routeModal: null });
  };

  const openLocalInput = (factoryId: string, item?: string, editingId?: string, rate?: number) => {
    const f = world?.factories.find((x) => x.id === factoryId);
    if (editingId && f) {
      const li = (f.localInputs || []).find((x) => x.id === editingId);
      if (li) {
        up({ localInputModal: { factoryId, item: li.item, rate: li.rate, t: li.t, editingId } });
        return;
      }
    }
    up({
      localInputModal: {
        factoryId,
        item: item || 'Iron Ore',
        rate: rate ?? 60,
        t: defaultTransportForItem(item || 'Iron Ore'),
        editingId,
      },
    });
  };

  const saveLocalInput = () => {
    const m = st.localInputModal;
    if (!m || !m.factoryId) return;
    const rate = Math.max(0, parseFloat(String(m.rate)) || 0);
    mutateWorld((w) => {
      const f = w.factories.find((x) => x.id === m.factoryId);
      if (!f) return;
      if (!f.localInputs) f.localInputs = [];
      if (m.editingId) {
        const li = f.localInputs.find((x) => x.id === m.editingId);
        if (li) {
          li.item = m.item;
          li.rate = rate;
          li.t = (m.t || defaultTransportForItem(m.item)) as Transport;
        }
      } else {
        f.localInputs.push({
          id: 'li_' + Date.now(),
          item: m.item,
          rate,
          t: (m.t || defaultTransportForItem(m.item)) as Transport,
        });
      }
    });
    up({ localInputModal: null });
  };

  const removeLocalInput = (factoryId: string, inputId: string) => {
    mutateWorld((w) => {
      const f = w.factories.find((x) => x.id === factoryId);
      if (!f) return;
      f.localInputs = (f.localInputs || []).filter((x) => x.id !== inputId);
      f.sections.forEach((sec) => {
        sec.rows.forEach((row) => {
          row.sources = (row.sources ?? []).filter((s) => s.kind !== 'local' || s.localInputId !== inputId);
        });
      });
    });
    up({ localInputModal: null });
  };

  const reorderFlows = (factoryId: string, dir: 'import' | 'export', orderedItems: string[]) => {
    mutateWorld((w) => {
      const f = w.factories.find((x) => x.id === factoryId);
      if (!f) return;
      if (dir === 'import') f.importOrder = orderedItems;
      else f.exportOrder = orderedItems;
    });
  };

  const toggleFav = (name: string) => {
    if (!ready) return;
    up((s) => ({
      favItems: s.favItems.includes(name) ? s.favItems.filter((x) => x !== name) : s.favItems.concat([name]),
    }));
    void runCommands((d) => [d.envelope('toggleFavoriteItem', GLOBAL_SCOPE, { item: name })]);
  };

  const toggleFactoryItemFavorite = (factoryId: string, item: string) => {
    mutateWorld((w) => {
      const factory = w.factories.find((f) => f.id === factoryId);
      if (!factory) return;

      const favorites = factory.favoriteItems ?? [];
      factory.favoriteItems = favorites.includes(item)
        ? favorites.filter((favorite) => favorite !== item)
        : [...favorites, item];
    });
  };

  const toggleFavFactory = (id: string) => {
    if (!ready) return;
    up((s) => ({
      favFactories: s.favFactories.includes(id)
        ? s.favFactories.filter((x) => x !== id)
        : s.favFactories.concat([id]),
    }));
    void runCommands((d) => [d.envelope('toggleFavoriteFactory', GLOBAL_SCOPE, { factory_id: id })]);
  };

  /** Add a new world in memory and save it as createWorld + legacyMutation in one transaction. */
  const addWorld = (w: World, description: string) => {
    up((s) => ({ worlds: s.worlds.concat([w]), worldId: w.id, screen: 'map' as Screen, selFactory: null, mapLock: null }));
    void runCommands((d) => [
      { ...d.envelope('createWorld', w.id, { name: w.name, origin: 'manual', reference_dataset_id: null }), at: w.createdAt },
      d.envelope('legacyMutation', w.id, { description, before_hash: 'none', after: w }),
    ]);
  };

  const createWorld = () => {
    if (!ready) return;
    addWorld(createEmptyWorld('New Save ' + (st.worlds.length + 1)), 'create world');
  };

  const loadSampleWorld = () => {
    if (!ready) return;
    addWorld(instantiateTemplate(SAMPLE_WORLD, recipeById), 'load sample world');
  };

  const renameWorld = (id: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed || !ready) return;
    const before = st.worlds.find((x) => x.id === id);
    if (!before) return;
    const after: World = JSON.parse(JSON.stringify(before));
    after.name = trimmed;
    touchWorld(after);
    up((s) => ({ worlds: s.worlds.map((w) => (w.id === id ? after : w)) }));
    void runCommands((d) => [
      d.envelope('renameWorld', id, { name: trimmed }),
      d.envelope('legacyMutation', id, { description: 'rename world', before_hash: hashWorld(before), after }),
    ]);
  };

  const deleteWorld = (id: string) => {
    if (!ready) return;
    up((s) => ({
      worlds: s.worlds.filter((w) => w.id !== id),
      worldId: s.worldId === id ? null : s.worldId,
      selFactory: s.worldId === id ? null : s.selFactory,
      screen: s.worldId === id ? ('worlds' as Screen) : s.screen,
      mapLock: s.worldId === id ? null : s.mapLock,
    }));
    void runCommands((d) => [d.envelope('deleteWorld', id, {})]);
  };

  const movePin = (fid: string, x: number, y: number) => {
    mutateWorld((w) => {
      const f = w.factories.find((ff) => ff.id === fid);
      if (f) {
        f.x = Math.round(x * 100) / 100;
        f.y = Math.round(y * 100) / 100;
      }
    });
  };

  /**
   * Export every world to `.satisfactories.json.gz`. Read-only mode (migration failed)
   * saves the old v10 JSON backup instead, straight from localStorage's data.
   * Returns false when the user cancelled.
   */
  const exportData = async (): Promise<boolean> => {
    if (persistence === 'read-only') {
      return saveBackupToFile(
        buildBackupEnvelope({ worlds: st.worlds, worldId: st.worldId, favItems: st.favItems, favFactories: st.favFactories }),
      );
    }
    if (!ready) return false;
    const out = await exportDecisions();
    const saved = await saveBytes(out.filename, out.bytes, EXPORT_FILE_TYPE);
    if (saved) await markExported(out.exportedAt);
    refreshExportInfo();
    return saved;
  };

  /**
   * Import a `.satisfactories.json.gz` export or a legacy `satisfactories-backup-*.json`.
   * Replaces every world on this device after a confirmation. Returns false when cancelled.
   */
  const importData = async (): Promise<boolean> => {
    if (persistence === 'loading') return false;
    const file = await pickFile(
      { 'application/gzip': ['.gz'], 'application/json': ['.json'] },
      'Satisfactories export or backup',
    );
    if (!file) return false;
    const result = await importDecisions(file, (p) =>
      window.confirm(
        `This replaces all worlds on this device with the ${p.summary.worlds} world${p.summary.worlds === 1 ? '' : 's'} in ${file.name}. Continue?`,
      ),
    );
    if (!result) return false;
    if (persistence === 'read-only') {
      // Dexie now has data; the next boot uses it.
      window.location.reload();
      return true;
    }
    replaceData({
      worlds: worldsFromDecisions(result.loaded),
      worldId: result.prepared.activeWorldId,
      favItems: result.loaded.favorites.items,
      favFactories: result.loaded.favorites.factories,
    });
    refreshExportInfo();
    return true;
  };

  return {
    setRowCount,
    removeRow,
    addSection,
    renameSection,
    removeSection,
    openRecipePicker,
    pickRecipe,
    resetFactory,
    commitFactory,
    openCreateFactory,
    openCreateFactoryWithShape,
    openEditFactory,
    saveFactory,
    drawShape,
    editShape,
    clearShape,
    includeMachine,
    excludeMachine,
    clearMachineOverride,
    setFloorSettings,
    movePinToShapeCenter,
    confirmLine,
    renameLine,
    archiveLine,
    splitLine,
    mergeLines,
    assignMachineToLine,
    removeMachineFromLine,
    confirmLink,
    rejectLink,
    setStorageRole,
    assignMachinesToLine,
    clearMachineOverrides,
    dismissAuditItem,
    confirmLines,
    confirmLinks,
    confirmTransportLink,
    confirmTransportLinks,
    rejectTransportLink,
    saveDraft,
    deleteDraft,
    restoreDraft,
    openRoute,
    addFlowLeg,
    saveRoute,
    removeRoute,
    openAddExportResource,
    saveAddExportResource,
    removeExportResource,
    openAddReceivingStation,
    confirmAddReceivingStation,
    openStationCreate,
    openStationEdit,
    updateStationModal,
    addStationVehicleDraft,
    removeStationVehicleDraft,
    setStationVehicleDestinationDraft,
    saveStation,
    removeStation,
    openLocalInput,
    saveLocalInput,
    removeLocalInput,
    reorderFlows,
    toggleFav,
    toggleFactoryItemFavorite,
    toggleFavFactory,
    createWorld,
    loadSampleWorld,
    renameWorld,
    deleteWorld,
    movePin,
    exportData,
    importData,
    openFactory,
  };
}
