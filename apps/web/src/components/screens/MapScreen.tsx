import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { fmt, statusMeta } from '../../data/gameData';
import { aggregate, aggregateEffective, exportRemainder, itemExported, itemSupply, localInputByItem, rollupWorld } from '../../state/derive';
import { buildFlows, applyFlowOrder } from '../../state/flows';
import { buildMapConnections, connectionCount } from '@satisfactories/model';
import { allocationShipments } from '../../model/shipments';
import { useActions, useStore, useWorld } from '../../state/store';
import type { Factory, World } from '../../types';
import { FlowList, ItemSquare, MONO, ProducedRow, SG, SectionLabel, TransportBadge } from '../bits';
import { SplitLayout } from '../SplitLayout';
import { FilterDropdown, FilterHeading, FilterOption, LayerToggle } from '../FilterDropdown';
import {
  buildingFilterLabel,
  factoryFilterActive,
  factoryFilterLabel,
  getRememberedLayers,
  getRememberedNetworks,
  getRememberedLineLinks,
  LINE_LINK_OPTIONS,
  rememberLineLinks,
  type LineLinkMedium,
  getRememberedNodeFilter,
  networkFilterLabel,
  nodeFilterLabel,
  rememberLayers,
  rememberNetworks,
  rememberNodeFilter,
  type MapLayerVisibility,
} from '../../map/filterBar';
import type { MapCamera } from '../../map/camera';
import {
  DEFAULT_MACHINE_CATEGORIES,
  MACHINE_CATEGORY_OPTIONS,
  isMachineCategory,
  type MachineCategory,
} from '../../map/layers/machineCategories';
import { startMachineSource, type MachineSourceInfo } from '../../map/machineSource';
import { MapErrorBoundary } from '../../map/MapErrorBoundary';
import { BASEMAPS, DEFAULT_BASEMAP, getRememberedBasemap, rememberBasemap } from '../../map/tiles';
import type { MapErrorKind } from '../../map/mapError';
import { HEAVY_NETWORK_KINDS, NETWORK_OPTIONS, networkCounts } from '../../map/layers/networkKinds';
import { loadHeavyNetwork, loadNetworkData, type HeavyNetwork } from '../../map/networkSource';
import { loadResourceNodes } from '../../map/resourceNodeSource';
import {
  NODE_PURITIES,
  PURITY_LABEL,
  RESOURCE_KINDS,
  RESOURCE_OPTIONS,
  resourceCounts,
  resourceLabel,
  type NodeFilter,
  type NodePurity,
} from '../../map/layers/resourceKinds';
import { useSaveLinks } from '../../saveImport/useSaveLinks';
import { useFactoryShapes, type WorldShapes } from '../../decisions/useFactoryShapes';
import { useFactoryLines, useFactorySave, useLivePreview, useResolved, useUnassigned, useWorldBalance, type FactorySaveView } from '../../fromSave/useMembership';
import { assignFloors, type FloorAssignment } from '../../fromSave/floors';
import type { SnapshotHandle } from '../../map/machineSource';
import { ShapeToolbar, type ShapeIntent } from '../../fromSave/ShapeToolbar';
import { shapeProblem, type ShapeTool } from '../../map/shapes';
import type { MachineEmphasis, PopupExtras } from '../../map/layers/machines';
import type { LineLinkArrow } from '../../map/lineLinks';
import { useFactoryLineState } from '../../fromSave/useLineState';
import { clearAuditMap, getAuditUi, useAuditUi } from '../../audit/uiState';
import { lineIdOfHighlight, toggleSplitPart, type FactoryLineState, type SplitDraft } from '../../fromSave/lineState';
import type {
  FactoryLines,
  HeavyNetworkKind,
  NetworkData,
  NetworkKind,
  ResourceNodePoint,
  SaveBalance,
  WorldPointCm,
} from '@satisfactories/snapshot-store';
import { factoryBalance, itemFactoryNetsFromSave, UNASSIGNED_ID, worldSummary } from '../../fromSave/saveBalance';

/** One line under each Base map option. */
const BASEMAP_HINT: Record<string, string> = {
  'game-16384': 'The in-game map art, zooms to 1000%',
  'terrain-32768': 'Biome colours, no contours, zooms to 4000%',
  'relief-32768': 'Strong hill shading and outlines, zooms to 4000%',
};

const linkButton: CSSProperties = {
  background: 'none',
  border: 'none',
  padding: 0,
  color: '#F5A95B',
  fontSize: 11,
  cursor: 'pointer',
};

const NETWORK_LABELS = Object.fromEntries(NETWORK_OPTIONS.map((o) => [o.kind, o.label])) as Record<NetworkKind, string>;
const NO_SHAPES: readonly { id: string; color: string; polygon: null }[] = [];

export interface Conn {
  key: string;
  a: string;
  b: string;
  items: { item: string; rate: number; t: string; from: string; to: string }[];
}

const FOCUS_DEBOUNCE_MS = 80;

function useDebouncedMapFocus() {
  const { st, up } = useStore();
  const timerRef = useRef<ReturnType<typeof setTimeout>>();

  const setHoverPin = useCallback(
    (id: string | null) => {
      up({ hoverPin: id });
      clearTimeout(timerRef.current);
      if (id) {
        timerRef.current = setTimeout(() => {
          up({ mapFocus: { type: 'factory', id } });
        }, FOCUS_DEBOUNCE_MS);
      } else {
        up({ mapFocus: null });
      }
    },
    [up],
  );

  const setHoverRoute = useCallback(
    (key: string | null) => {
      up({ hoverRoute: key });
      clearTimeout(timerRef.current);
      if (key) {
        timerRef.current = setTimeout(() => {
          up({ mapFocus: { type: 'route', key } });
        }, FOCUS_DEBOUNCE_MS);
      } else {
        up({ mapFocus: null });
      }
    },
    [up],
  );

  useEffect(() => () => clearTimeout(timerRef.current), []);

  return { hoverPin: st.hoverPin, hoverRoute: st.hoverRoute, setHoverPin, setHoverRoute };
}

// Phase 2.1: the MapLibre map. Lazy, so MapLibre (about 1 MB) loads with the map, not at startup.
const MapCanvas = lazy(() => import('../../map/MapCanvas'));
// Phase 2.2: the factory's "From save" section (pulls the reference data for display names).
const FromSavePanel = lazy(() => import('../../fromSave/FromSavePanel'));
// The factory screen's Floor viewer, in the factory panel too (Rob, Dec 5).
const FloorViewer = lazy(() => import('../../fromSave/FloorViewer'));
const FactoryAuditTray = lazy(() => import('../../audit/AuditPanels').then((m) => ({ default: m.FactoryAuditTray })));
/** The audit draw request a map screen already started drawing for (survives a remount). */
let drawnForToken = 0;

/** The shape tool, with what a finished outline is for. */
type ToolState =
  | { kind: 'idle' }
  | { kind: 'draw'; intent: ShapeIntent; token: number }
  | { kind: 'edit'; intent: ShapeIntent; polygon: WorldPointCm[]; token: number };

let toolTokens = 0;

/** Popup buttons: add / exclude / clear override for the selected factory. */
function membershipButtons(
  key: string,
  factory: { id: string; name: string },
  shapes: WorldShapes,
  members: ReadonlySet<string> | null,
  act: { include: (k: string) => void; exclude: (k: string) => void; clear: (k: string) => void },
  close: () => void,
): HTMLElement {
  const root = document.createElement('div');
  root.className = 'machine-popup-actions';
  root.dataset.testid = 'machine-popup-actions';
  const s = shapes.byId[factory.id];
  const included = !!s?.include.includes(key);
  const excluded = !!s?.exclude.includes(key);
  const button = (label: string, testid: string, fn: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset.testid = testid;
    b.addEventListener('click', () => {
      fn();
      close();
    });
    root.append(b);
  };
  if (included || excluded) {
    const note = document.createElement('span');
    note.textContent = included ? `Added to ${factory.name} by hand` : `Excluded from ${factory.name}`;
    root.append(note);
    button('Clear override', 'popup-clear-override', () => act.clear(key));
  } else if (members?.has(key)) {
    button(`Exclude from ${factory.name}`, 'popup-exclude', () => act.exclude(key));
  } else {
    button(`Add to ${factory.name}`, 'popup-include', () => act.include(key));
  }
  return root;
}

/** Phase 3: popup buttons for the selected factory's lines (add / remove, or the split's A / B). */
function lineButtons(
  p: { key: string; recipe_short: string | null },
  state: FactoryLineState,
  factoryMembers: ReadonlySet<string>,
  split: SplitDraft | null,
  act: {
    assign: (lineId: string, k: string) => void;
    remove: (lineId: string, k: string) => void;
    setSplit: (d: SplitDraft) => void;
  },
  close: () => void,
): HTMLElement | null {
  const root = document.createElement('div');
  root.className = 'machine-popup-actions';
  root.dataset.testid = 'machine-popup-lines';
  const button = (label: string, testid: string, fn: () => void, keepOpen = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset.testid = testid;
    b.addEventListener('click', () => {
      fn();
      if (!keepOpen) close();
    });
    root.append(b);
    return b;
  };
  const splitLine = split ? state.confirmed.find((v) => v.line.id === split.lineId) : undefined;
  if (split && splitLine && splitLine.current.includes(p.key)) {
    const inB = split.b.includes(p.key);
    const note = document.createElement('span');
    note.textContent = `Split ${splitLine.line.name}: part ${inB ? 'B' : 'A'}`;
    root.append(note);
    button(inB ? 'Put in part A' : 'Put in part B', inB ? 'popup-split-a' : 'popup-split-b', () => act.setSplit(toggleSplitPart(split, p.key, !inB)));
    return root;
  }
  const holder = state.confirmed.find((v) => v.current.includes(p.key));
  if (holder) {
    button(`Remove from ${holder.line.name}`, 'popup-line-remove', () => act.remove(holder.line.id, p.key));
    return root;
  }
  if (!factoryMembers.has(p.key)) return null;
  const candidates = state.confirmed.filter((v) => v.line.recipe_short === p.recipe_short);
  if (candidates.length === 0) return null;
  const open = button('Add to line…', 'popup-line-add', () => {
    open.remove();
    for (const v of candidates) button(v.line.name, 'popup-line-add-option', () => act.assign(v.line.id, p.key)).dataset.lineId = v.line.id;
  }, true);
  return root;
}

function MapCanvasFallback() {
  return (
    <div
      data-testid="map-canvas-loading"
      style={{ position: 'absolute', inset: 0, borderRadius: 12, border: '1px solid #1C2027' }}
    />
  );
}

/** Machine category chips, remembered for the session like the camera. */
let rememberedMachineCategories: readonly MachineCategory[] = DEFAULT_MACHINE_CATEGORIES;

export function MapScreen({ cameras }: { cameras: Map<string, MapCamera> }) {
  const { st, up, openFactory } = useStore();
  const world = useWorld();
  const { links } = useSaveLinks();
  const save = links[world.id];
  // Which world's map couldn't start (no WebGL2, chunk failed): its drawing toolbar has nothing to draw on.
  const [mapFailedFor, setMapFailedFor] = useState<string | null>(null);
  const onMapFailure = useCallback((kind: MapErrorKind | null) => setMapFailedFor(kind ? world.id : null), [world.id]);
  const mapFailed = mapFailedFor === world.id;

  // Phase 2.1 Track 2: the machine layer from the linked save's current snapshot. Started here, as
  // the screen opens, so the snapshot worker boots while the map chunk loads.
  const [machineCategories, setMachineCategories] = useState<readonly MachineCategory[]>(rememberedMachineCategories);
  const machineCategoriesRef = useRef(machineCategories);
  machineCategoriesRef.current = machineCategories;
  const machineSource = useMemo(() => (save ? startMachineSource(save, machineCategoriesRef.current) : null), [save]);
  const [machineInfo, setMachineInfo] = useState<MachineSourceInfo | null>(null);
  useEffect(() => {
    setMachineInfo(null);
    if (!machineSource) return;
    let alive = true;
    void machineSource.info.then((i) => alive && setMachineInfo(i));
    return () => {
      alive = false;
    };
  }, [machineSource]);
  const toggleMachineCategory = useCallback((c: MachineCategory) => {
    setMachineCategories((cur) => {
      const next = cur.includes(c) ? cur.filter((x) => x !== c) : MACHINE_CATEGORY_OPTIONS.map((o) => o.category).filter((x) => x === c || cur.includes(x));
      rememberedMachineCategories = next;
      return next;
    });
  }, []);
  const setMachineCategoriesTo = useCallback((list: readonly MachineCategory[]) => {
    const next = MACHINE_CATEGORY_OPTIONS.map((o) => o.category).filter((c) => list.includes(c));
    rememberedMachineCategories = next;
    setMachineCategories(next);
  }, []);
  // Show/hide switches for the factory icons and outlines, remembered for the session.
  const [layers, setLayers] = useState<MapLayerVisibility>(getRememberedLayers);
  const toggleLayer = useCallback((k: keyof MapLayerVisibility) => {
    setLayers((cur) => {
      const next = { ...cur, [k]: !cur[k] };
      rememberLayers(next);
      return next;
    });
  }, []);
  // The Base map dropdown: which hi-res art sits under everything. Remembered in this browser.
  const [basemapId, setBasemapId] = useState(() => getRememberedBasemap().id);
  const pickBasemap = useCallback((id: string) => {
    rememberBasemap(id);
    setBasemapId(id);
  }, []);
  // The Networks switches (rail, hypertubes, truck routes, drones, belts, pipes, power): all off at first, remembered
  // for the session. The data loads once per snapshot, the first time the map has a snapshot.
  const [networksOn, setNetworksOn] = useState<readonly NetworkKind[]>(getRememberedNetworks);
  const toggleNetwork = useCallback((k: NetworkKind) => {
    setNetworksOn((cur) => {
      const next = cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k];
      rememberNetworks(next);
      return next;
    });
  }, []);
  // The line-link arrows inside a selected factory (belt links, pipe links): both on at first,
  // switched from the Networks dropdown, remembered for the session.
  const [lineLinksOn, setLineLinksOn] = useState<readonly LineLinkMedium[]>(getRememberedLineLinks);
  const toggleLineLinks = useCallback((m: LineLinkMedium) => {
    setLineLinksOn((cur) => {
      const next = cur.includes(m) ? cur.filter((x) => x !== m) : [...cur, m];
      rememberLineLinks(next);
      return next;
    });
  }, []);
  // The Nodes dropdown (resource nodes): every node on at first, remembered for the session.
  const [nodeFilter, setNodeFilterState] = useState<NodeFilter>(getRememberedNodeFilter);
  const setNodeFilter = useCallback((f: (cur: NodeFilter) => NodeFilter) => {
    setNodeFilterState((cur) => {
      const next = f(cur);
      rememberNodeFilter(next);
      return next;
    });
  }, []);
  const toggleIn = <T,>(list: readonly T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const actions = useActions();
  const { openCreateFactory, movePin } = actions;
  const { hoverPin, hoverRoute, setHoverPin, setHoverRoute } = useDebouncedMapFocus();

  // ---- Phase 2.2: shapes, membership, floors --------------------------------------------------
  const shapes = useFactoryShapes(world.id);
  const snapshot = useResolved(machineSource?.snapshot);
  const [networkData, setNetworkData] = useState<NetworkData | null>(null);
  useEffect(() => {
    setNetworkData(null);
    if (!snapshot) return;
    let alive = true;
    void loadNetworkData(snapshot).then((d) => alive && setNetworkData(d));
    return () => {
      alive = false;
    };
  }, [snapshot]);
  // Belts, pipes and power lines are big on a large save, so each loads on its own, the first time its
  // switch is on for this snapshot (cached after that).
  const [heavy, setHeavy] = useState<Partial<Record<HeavyNetworkKind, HeavyNetwork>>>({});
  useEffect(() => setHeavy({}), [snapshot]);
  useEffect(() => {
    if (!snapshot) return;
    let alive = true;
    for (const kind of HEAVY_NETWORK_KINDS) {
      if (!networksOn.includes(kind)) continue;
      void loadHeavyNetwork(snapshot, kind).then((net) => {
        if (alive) setHeavy((cur) => (cur[kind] === net ? cur : { ...cur, [kind]: net }));
      });
    }
    return () => {
      alive = false;
    };
  }, [snapshot, networksOn]);
  const networkCount = useMemo(() => networkCounts(networkData), [networkData]);
  // Resource nodes load with the snapshot either way: the extractor popups read them too.
  const [nodeData, setNodeData] = useState<ResourceNodePoint[] | null>(null);
  useEffect(() => {
    setNodeData(null);
    if (!snapshot) return;
    let alive = true;
    void loadResourceNodes(snapshot).then((d) => alive && setNodeData(d));
    return () => {
      alive = false;
    };
  }, [snapshot]);
  const nodeCount = useMemo(() => resourceCounts(nodeData), [nodeData]);
  const nodesProp = useMemo(() => ({ data: nodeData, filter: nodeFilter }), [nodeData, nodeFilter]);
  const networksProp = useMemo(() => ({ data: networkData, shown: networksOn, heavy }), [networkData, networksOn, heavy]);
  const [tool, setTool] = useState<ToolState>({ kind: 'idle' });
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const [draft, setDraft] = useState<WorldPointCm[] | null>(null);
  const [finishSignal, setFinishSignal] = useState(0);
  const [finishProblem, setFinishProblem] = useState<string | null>(null);
  const preview = useLivePreview(snapshot, tool.kind === 'idle' ? null : draft);
  const [showUnassigned, setShowUnassigned] = useState(false);
  const unassigned = useUnassigned(snapshot, shapes);
  const saveBalance = useWorldBalance(snapshot, shapes);
  const unassignedKeys = useMemo(() => (showUnassigned && unassigned ? new Set(unassigned.keys) : null), [showUnassigned, unassigned]);

  const mapLockRef = useRef(st.mapLock);
  mapLockRef.current = st.mapLock;
  const pinOpenTimerRef = useRef<ReturnType<typeof setTimeout>>();

  const lockedPinId = st.mapLock?.type === 'factory' ? st.mapLock.id : null;

  const clearLock = useCallback(() => {
    up({ mapLock: null });
  }, [up]);

  const openPinDetail = useCallback(
    (id: string) => {
      clearTimeout(pinOpenTimerRef.current);
      openFactory(id);
    },
    [openFactory],
  );

  const scheduleOpenPinDetail = useCallback(
    (id: string) => {
      clearTimeout(pinOpenTimerRef.current);
      pinOpenTimerRef.current = setTimeout(() => openFactory(id), 280);
    },
    [openFactory],
  );

  const lockedFactory = lockedPinId ? world.factories.find((f) => f.id === lockedPinId) ?? null : null;
  const lockedShape = lockedPinId ? shapes.byId[lockedPinId] ?? null : null;
  const { view: lockedView, error: lockedError } = useFactorySave(snapshot, lockedFactory ? lockedFactory.id : null, shapes);
  const [floorFilter, setFloorFilter] = useState<number | null>(null);
  useEffect(() => setFloorFilter(null), [lockedPinId]);
  // Every member's floor for the Floor viewer, as the factory screen works it out.
  const lockedFloors = useMemo(
    () => (lockedView ? assignFloors(lockedView.floors, lockedView.membership.machines, lockedView.membership.members) : null),
    [lockedView],
  );
  // Track 1c: suggested lines for the selected factory's members; clicking one highlights it.
  const lockedMemberKeys = lockedView ? lockedView.membership.members : null;
  const { lines: lockedLines, error: linesError } = useFactoryLines(snapshot, lockedMemberKeys);
  const [lineHighlight, setLineHighlight] = useState<string | null>(null);
  useEffect(() => setLineHighlight(null), [lockedPinId]);
  // Phase 3 track 1c: "Show on map" / "Draw a factory here" from an audit card.
  const auditUi = useAuditUi();
  const auditReq = auditUi.mapRequest && auditUi.mapRequest.worldId === world.id ? auditUi.mapRequest : null;
  const auditKeys = auditReq && !auditReq.draw && auditReq.keys.length && !lineHighlight ? auditReq.keys : null;
  // A new "Show on map" wins over a line picked earlier; picking a line afterwards wins again.
  useEffect(() => {
    if (auditUi.mapRequest && !auditUi.mapRequest.draw) setLineHighlight(null);
  }, [auditUi.mapRequest]);
  // A card's machines may sit in a category that is off (storage is off by default): turn those
  // categories on, so the layer loads them and the highlight shows.
  useEffect(() => {
    if (!auditReq || auditReq.draw || !auditReq.keys.length || !snapshot) return;
    let alive = true;
    snapshot.store.buildablesByKeys(snapshot.snapshotId, auditReq.keys).then(
      (rows) => {
        if (!alive) return;
        const need = new Set(rows.map((r) => r.category).filter(isMachineCategory));
        setMachineCategories((cur) => {
          if ([...need].every((c) => cur.includes(c))) return cur;
          const next = MACHINE_CATEGORY_OPTIONS.map((o) => o.category).filter((c) => need.has(c) || cur.includes(c));
          rememberedMachineCategories = next;
          return next;
        });
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auditReq?.token, snapshot]);
  useEffect(() => {
    // selecting another factory (or none) lets go of a card's highlight
    if (auditReq && !auditReq.draw && auditReq.factoryId !== lockedPinId) clearAuditMap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lockedPinId]);
  // Phase 3 track 1b: confirmed lines, the split being set up, and arrows between lines.
  const lockedLineState = useFactoryLineState(world.id, lockedFactory ? lockedFactory.id : null, lockedView, lockedLines);
  const [split, setSplit] = useState<SplitDraft | null>(null);
  const splitRef = useRef(split);
  splitRef.current = split;
  useEffect(() => setSplit(null), [lockedPinId]);
  const splitView = split && lockedLineState ? lockedLineState.confirmed.find((v) => v.line.id === split.lineId) ?? null : null;
  useEffect(() => {
    if (split && lockedLineState && !splitView) setSplit(null);
  }, [split, lockedLineState, splitView]);
  /** The machines the highlighted suggestion or confirmed line holds, or null. */
  const highlightedKeys = useMemo(() => {
    if (!lineHighlight) return null;
    const lid = lineIdOfHighlight(lineHighlight);
    if (lid) return lockedLineState?.confirmed.find((v) => v.line.id === lid)?.current ?? null;
    if (!lockedLines) return null;
    return [...lockedLines.lines, ...lockedLines.unwired].find((l) => l.fingerprint === lineHighlight)?.member_keys ?? null;
  }, [lineHighlight, lockedLines, lockedLineState]);
  const lineArrows: LineLinkArrow[] | null = useMemo(() => {
    if (!lockedLineState) return null;
    const out: LineLinkArrow[] = [];
    for (const k of lockedLineState.links) {
      if (k.status === 'rejected' || !k.from.center || !k.to.center) continue;
      if (!lineLinksOn.includes(k.medium as LineLinkMedium)) continue;
      out.push({ key: k.key, from: k.from.center, to: k.to.center, status: k.status, medium: k.medium });
    }
    return out;
  }, [lockedLineState, lineLinksOn]);
  const onMachineShiftClick = useMemo(
    () => (split && splitView ? (key: string) => splitView.current.includes(key) && setSplit((d) => (d ? toggleSplitPart(d, key) : d)) : null),
    [split, splitView],
  );

  const startTool = useCallback((next: { kind: 'draw'; intent: ShapeIntent } | { kind: 'edit'; intent: ShapeIntent; polygon: WorldPointCm[] }) => {
    setDraft(next.kind === 'edit' ? next.polygon : null);
    setFinishProblem(null);
    setTool({ ...next, token: ++toolTokens });
  }, []);
  useEffect(() => {
    if (auditReq?.draw && drawnForToken !== auditReq.token) {
      drawnForToken = auditReq.token;
      startTool({ kind: 'draw', intent: { kind: 'new' } });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auditReq?.token]);
  const stopTool = useCallback(() => {
    setTool({ kind: 'idle' });
    setDraft(null);
    setFinishProblem(null);
  }, []);

  /** One command per finished draw or saved edit. */
  const commitShape = useCallback(
    (intent: ShapeIntent, polygon: WorldPointCm[]) => {
      stopTool();
      if (intent.kind === 'new') {
        // Drawn around built machines: the factory starts Operational (an empty area stays Planned).
        if (!snapshot) actions.openCreateFactoryWithShape(polygon);
        else
          void snapshot.store
            .previewMembership(snapshot.snapshotId, polygon)
            .then(
              (p) => (p.byCategory.production ?? 0) + (p.byCategory.extractor ?? 0) + (p.byCategory.generator ?? 0) > 0,
              () => false,
            )
            .then((overSave) => actions.openCreateFactoryWithShape(polygon, { overSave }));
      } else if (intent.kind === 'attach') void actions.drawShape(intent.factoryId, polygon);
      else void actions.editShape(intent.factoryId, polygon);
    },
    [actions, stopTool, snapshot],
  );

  const onShapeFinished = useCallback(
    (polygon: WorldPointCm[]) => {
      const t = toolRef.current;
      if (t.kind !== 'draw') return;
      const problem = shapeProblem(polygon);
      if (problem) {
        // Nothing is saved; keep the outline so it can be fixed, with the reason on the toolbar.
        if (polygon.length >= 3) {
          startTool({ kind: 'edit', intent: t.intent, polygon });
          setFinishProblem(problem);
        } else setFinishProblem(problem);
        return;
      }
      commitShape(t.intent, polygon);
    },
    [commitShape, startTool],
  );

  const editProblem = tool.kind === 'edit' && draft ? shapeProblem(draft) : null;
  const toolProblem = tool.kind === 'edit' ? editProblem : finishProblem;
  const canSave = tool.kind === 'edit' && !!draft && !editProblem;
  const saveEdit = useCallback(() => {
    const t = toolRef.current;
    if (t.kind !== 'edit' || !draft || shapeProblem(draft)) return;
    commitShape(t.intent, draft);
  }, [commitShape, draft]);

  const shapeTool: ShapeTool = useMemo(() => {
    if (tool.kind === 'idle') return { kind: 'idle' };
    const fid = tool.intent.kind === 'new' ? null : tool.intent.factoryId;
    const color = (fid && world.factories.find((f) => f.id === fid)?.color) || '#F5882E';
    if (tool.kind === 'draw') return { kind: 'draw', color, token: tool.token };
    return { kind: 'edit', color, polygon: tool.polygon, hideFactoryId: tool.intent.kind === 'edit' ? tool.intent.factoryId : null, token: tool.token };
  }, [tool, world.factories]);

  // The selected factory's members bright, the rest dimmed; the floor filter dims the other floors.
  const machineEmphasis: MachineEmphasis | null = useMemo(() => {
    if (tool.kind !== 'idle') return null;
    // An audit card's machines, inside a factory or not.
    if (auditKeys && !splitView) return { members: new Set(auditKeys), offFloor: new Set<string>() };
    if (!lockedView) return null;
    // A split shows its line, part B ringed blue; a highlighted line narrows the bright set to it.
    const members = new Set(splitView ? splitView.current : highlightedKeys ?? lockedView.membership.members);
    const offFloor = new Set<string>();
    if (floorFilter !== null) for (const k of members) if (lockedView.floors.floorByKey[k] !== floorFilter) offFloor.add(k);
    return { members, offFloor, partB: splitView && split ? new Set(split.b) : undefined };
  }, [tool.kind, lockedView, floorFilter, highlightedKeys, splitView, split, auditKeys]);

  // The factory's own members (not narrowed by a highlight), for the popup's buttons.
  const lockedMembers = useMemo(() => (lockedView ? new Set(lockedView.membership.members) : null), [lockedView]);
  const popupExtras: PopupExtras | null = useMemo(() => {
    if (!lockedFactory) return null;
    const fac = { id: lockedFactory.id, name: lockedFactory.name };
    const act = {
      include: (k: string) => void actions.includeMachine(fac.id, k),
      exclude: (k: string) => void actions.excludeMachine(fac.id, k),
      clear: (k: string) => void actions.clearMachineOverride(fac.id, k),
    };
    const lineAct = {
      assign: (lineId: string, k: string) => void actions.assignMachineToLine(lineId, k),
      remove: (lineId: string, k: string) => void actions.removeMachineFromLine(lineId, k),
      setSplit,
    };
    return (p, close) => {
      const root = membershipButtons(p.key, fac, shapes, lockedMembers, act, close);
      const lines = lockedLineState && lockedMembers ? lineButtons(p, lockedLineState, lockedMembers, split, lineAct, close) : null;
      if (!lines) return root;
      const wrap = document.createElement('div');
      wrap.append(lines, root);
      return wrap;
    };
  }, [lockedFactory, shapes, lockedMembers, actions, lockedLineState, split]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (toolRef.current.kind !== 'idle') stopTool();
        else if (splitRef.current) setSplit(null);
        else if (getAuditUi().mapRequest) clearAuditMap();
        else clearLock();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      clearTimeout(pinOpenTimerRef.current);
    };
  }, [clearLock, stopTool]);

  // Enter saves an edit (finishing a drawing is the map's: Terra Draw hears Enter there).
  useEffect(() => {
    if (tool.kind !== 'edit') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('input, textarea, select, button')) return;
      e.preventDefault();
      saveEdit();
    };
    window.addEventListener('keyup', onKey);
    return () => window.removeEventListener('keyup', onKey);
  }, [tool.kind, saveEdit]);

  const facs = world.factories;
  // An empty world with no linked save shows the empty state, unless a first factory is being drawn
  // (or named after drawing), so "Draw it on the map" works before any pin exists.
  const showMap = facs.length > 0 || !!save || tool.kind !== 'idle' || !!st.factoryModal?.shape;

  // A press on a pin that did not drag it: lock it, or open it when it is already locked.
  const onPinTap = useCallback(
    (id: string) => {
      if (mapLockRef.current?.type === 'factory' && mapLockRef.current.id === id) scheduleOpenPinDetail(id);
      else up({ mapLock: { type: 'factory', id }, mapFocus: { type: 'factory', id } });
    },
    [scheduleOpenPinDetail, up],
  );

  // A click inside a factory's outline selects it (never opens it: the outline is big).
  const onShapeTap = useCallback((id: string) => up({ mapLock: { type: 'factory', id }, mapFocus: { type: 'factory', id } }), [up]);

  // D-P2a: the map hands back stored percent (clamped 2.5–97.5); `movePin` rounds and writes it (a legacyMutation).
  const onPinMove = useCallback((id: string, x: number, y: number) => movePin(id, x, y), [movePin]);

  const onPinDragStart = useCallback(() => setHoverPin(null), [setHoverPin]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: facs.length, planned: 0, construction: 0, operational: 0, decommissioned: 0 };
    facs.forEach((f) => {
      c[f.status] = (c[f.status] || 0) + 1;
    });
    return c;
  }, [facs]);

  const statusFilters: [string, string][] = [
    ['all', 'All'],
    ['operational', 'Operational'],
    ['construction', 'Building'],
    ['planned', 'Planned'],
  ];

  const tagFilters = useMemo(() => {
    const allTags: string[] = [];
    facs.forEach((f) => f.tags.forEach((t) => {
      if (!allTags.includes(t)) allTags.push(t);
    }));
    return [{ label: 'All tags', key: 'all' }].concat(allTags.map((t) => ({ label: t, key: t })));
  }, [facs]);

  const visible = useMemo(
    () => facs.filter((f) => (st.statusFilter === 'all' || f.status === st.statusFilter) && (st.tagFilter === 'all' || f.tags.includes(st.tagFilter))),
    [facs, st.statusFilter, st.tagFilter],
  );

  const facById = useMemo(() => {
    const m: Record<string, Factory> = {};
    facs.forEach((f) => (m[f.id] = f));
    return m;
  }, [facs]);

  // Outlines follow the status and tag filters, like the pins.
  const visibleShapes = useMemo(
    () => visible.map((f) => ({ id: f.id, color: f.color, polygon: shapes.byId[f.id]?.polygon ?? null })),
    [visible, shapes],
  );

  const { connMap, connections } = useMemo(() => {
    const visibleIds = visible.map((f) => f.id);
    const shipments = allocationShipments(world);
    const allConnections = buildMapConnections(world, shipments);
    const routesVis = allConnections.filter((c) => visibleIds.includes(c.a) && visibleIds.includes(c.b));
    const cm: Record<string, Conn> = {};
    routesVis.forEach((c) => {
      cm[c.key] = c;
    });
    return { connMap: cm, connections: routesVis };
  }, [world, visible]);

  return (
    <div data-m-screen="" style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' }}>
      <div
        data-m-scrollx=""
        style={{
          height: 46,
          flex: '0 0 46px',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '0 16px',
          borderBottom: '1px solid #161A21',
          background: '#0C0D11',
          overflowX: 'auto',
          overflowY: 'hidden',
        }}
      >
        <LayerToggle
          testId="layer-toggle-icons"
          on={layers.icons}
          onToggle={() => toggleLayer('icons')}
          label="Icons"
          title={`${layers.icons ? 'Hide' : 'Show'} all factory icons`}
          icon={
            <svg width="12" height="12" viewBox="0 0 12 12">
              <circle cx="6" cy="6" r="4.5" fill="#F5882E" />
            </svg>
          }
        />
        <LayerToggle
          testId="layer-toggle-boundaries"
          on={layers.boundaries}
          onToggle={() => toggleLayer('boundaries')}
          label="Boundaries"
          title={`${layers.boundaries ? 'Hide' : 'Show'} all factory boundaries`}
          icon={
            <svg width="12" height="12" viewBox="0 0 12 12">
              <path d="M2 2.5 L10 1.5 L10.5 10 L1.5 10.5 Z" fill="#F5882E33" stroke="#F5882E" strokeWidth="1.2" />
            </svg>
          }
        />
        <div style={{ width: 1, height: 18, background: '#22262F', margin: '0 2px', flexShrink: 0 }}></div>
        <FilterDropdown
          id="factories"
          label="Factories"
          value={factoryFilterLabel({ key: st.statusFilter, label: statusFilters.find(([k]) => k === st.statusFilter)?.[1] ?? 'All' }, st.tagFilter)}
          active={factoryFilterActive(st.statusFilter, st.tagFilter)}
          title="Filter the factories on the map by status and tag"
        >
          <FilterHeading>Status</FilterHeading>
          {statusFilters.map(([k, lbl]) => (
            <FilterOption
              key={k}
              kind="radio"
              testId={`status-option-${k}`}
              checked={st.statusFilter === k}
              onSelect={() => up({ statusFilter: k })}
              label={lbl}
              color={k === 'all' ? '#727A85' : statusMeta(k).color}
              count={counts[k] || 0}
            />
          ))}
          {tagFilters.length > 1 && (
            <>
              <FilterHeading>Tags</FilterHeading>
              {tagFilters.map((t) => (
                <FilterOption
                  key={t.key}
                  kind="radio"
                  testId={`tag-option-${t.key}`}
                  checked={st.tagFilter === t.key}
                  onSelect={() => up({ tagFilter: t.key })}
                  label={t.label}
                />
              ))}
            </>
          )}
        </FilterDropdown>
        {machineInfo && (
          <FilterDropdown
            id="buildings"
            label="Buildings"
            value={buildingFilterLabel(machineCategories.length, MACHINE_CATEGORY_OPTIONS.length)}
            active={machineCategories.length > 0}
            title="Choose which buildings from the imported save show as dots"
            width={250}
          >
            <FilterHeading
              action={
                <span style={{ display: 'flex', gap: 8, textTransform: 'none', letterSpacing: 0 }}>
                  <button
                    type="button"
                    data-testid="buildings-all"
                    onClick={() => setMachineCategoriesTo(MACHINE_CATEGORY_OPTIONS.map((o) => o.category))}
                    style={linkButton}
                  >
                    All
                  </button>
                  <button type="button" data-testid="buildings-none" onClick={() => setMachineCategoriesTo([])} style={linkButton}>
                    None
                  </button>
                </span>
              }
            >
              Building dots
            </FilterHeading>
            {MACHINE_CATEGORY_OPTIONS.map((o) => {
              const on = machineCategories.includes(o.category);
              return (
                <FilterOption
                  key={o.category}
                  kind="check"
                  testId={`machine-chip-${o.category}`}
                  title={`${on ? 'Hide' : 'Show'} ${o.label.toLowerCase()} from the imported save`}
                  checked={on}
                  onSelect={() => toggleMachineCategory(o.category)}
                  label={o.label}
                  color={o.color}
                  count={machineInfo.counts[o.category] ?? 0}
                />
              );
            })}
            {unassigned && (
              <>
                <FilterHeading>Highlight</FilterHeading>
                <FilterOption
                  kind="check"
                  testId="unassigned-chip"
                  title={`${showUnassigned ? 'Hide' : 'Show'} machines that are in no factory`}
                  checked={showUnassigned}
                  onSelect={() => setShowUnassigned((v) => !v)}
                  label="Unassigned machines"
                  color="#FF5DA2"
                  hollow
                  count={unassigned.keys.length}
                  countProps={{ 'data-testid': 'unassigned-count', 'data-count': unassigned.keys.length }}
                />
              </>
            )}
          </FilterDropdown>
        )}
        {snapshot && (
          <FilterDropdown
            id="networks"
            label="Networks"
            value={networkFilterLabel(networksOn, NETWORK_LABELS)}
            active={networksOn.length > 0 || lineLinksOn.length < LINE_LINK_OPTIONS.length}
            title="Highlight the rail, hypertube, truck, drone, belt, pipe and power networks from the imported save, and show or hide the line links in a selected factory"
            width={230}
          >
            <FilterHeading>From the save</FilterHeading>
            {NETWORK_OPTIONS.map((o) => {
              const on = networksOn.includes(o.kind);
              const none = networkData !== null && networkCount[o.kind] === 0;
              return (
                <FilterOption
                  key={o.kind}
                  kind="check"
                  testId={`network-chip-${o.kind}`}
                  title={none ? `This save has no ${o.label.toLowerCase()}` : `${on ? 'Hide' : 'Show'} ${o.label.toLowerCase()}`}
                  checked={on}
                  disabled={none && !on}
                  onSelect={() => toggleNetwork(o.kind)}
                  label={o.label}
                  color={o.color}
                />
              );
            })}
            <FilterHeading>In the selected factory</FilterHeading>
            {LINE_LINK_OPTIONS.map((o) => {
              const on = lineLinksOn.includes(o.medium);
              return (
                <FilterOption
                  key={o.medium}
                  kind="check"
                  testId={`line-links-chip-${o.medium}`}
                  title={`${on ? 'Hide' : 'Show'} the ${o.label.toLowerCase()} between production lines (arrows)`}
                  checked={on}
                  onSelect={() => toggleLineLinks(o.medium)}
                  label={o.label}
                  color={o.color}
                />
              );
            })}
          </FilterDropdown>
        )}
        {snapshot && (
          <FilterDropdown
            id="nodes"
            label="Nodes"
            value={nodeFilterLabel(nodeFilter, RESOURCE_KINDS.length, resourceLabel)}
            active={nodeFilter.resources.length > 0 && nodeFilter.purities.length > 0}
            title="Show the resource nodes from the imported save, by resource and purity"
            width={240}
          >
            <FilterHeading
              action={
                <span style={{ display: 'flex', gap: 8, textTransform: 'none', letterSpacing: 0 }}>
                  <button type="button" data-testid="nodes-all" onClick={() => setNodeFilter((f) => ({ ...f, resources: RESOURCE_KINDS }))} style={linkButton}>
                    All
                  </button>
                  <button type="button" data-testid="nodes-none" onClick={() => setNodeFilter((f) => ({ ...f, resources: [] }))} style={linkButton}>
                    None
                  </button>
                </span>
              }
            >
              Resource
            </FilterHeading>
            {RESOURCE_OPTIONS.map((o) => {
              const on = nodeFilter.resources.includes(o.resource);
              const n = nodeCount[o.resource] ?? 0;
              const none = nodeData !== null && n === 0;
              return (
                <FilterOption
                  key={o.resource}
                  kind="check"
                  testId={`node-chip-${o.resource}`}
                  title={none ? `This save has no ${o.label} nodes` : `${on ? 'Hide' : 'Show'} ${o.label} nodes`}
                  checked={on}
                  disabled={none && !on}
                  onSelect={() => setNodeFilter((f) => ({ ...f, resources: toggleIn(f.resources, o.resource) }))}
                  label={o.label}
                  color={o.color}
                  count={nodeData ? n : undefined}
                />
              );
            })}
            <FilterHeading>Purity</FilterHeading>
            {NODE_PURITIES.map((p: NodePurity) => (
              <FilterOption
                key={p}
                kind="check"
                testId={`node-purity-${p}`}
                title={`${nodeFilter.purities.includes(p) ? 'Hide' : 'Show'} ${PURITY_LABEL[p].toLowerCase()} nodes`}
                checked={nodeFilter.purities.includes(p)}
                onSelect={() => setNodeFilter((f) => ({ ...f, purities: toggleIn(f.purities, p) }))}
                label={PURITY_LABEL[p]}
              />
            ))}
            <FilterHeading>Extractors</FilterHeading>
            <FilterOption
              kind="check"
              testId="node-hide-occupied"
              title="Hide nodes that already have an extractor on them"
              checked={nodeFilter.hideOccupied}
              onSelect={() => setNodeFilter((f) => ({ ...f, hideOccupied: !f.hideOccupied }))}
              label="Only free nodes"
            />
          </FilterDropdown>
        )}
        {BASEMAPS.length > 1 && (
          <FilterDropdown
            id="basemap"
            label="Base map"
            value={BASEMAPS.find((t) => t.id === basemapId)?.label ?? DEFAULT_BASEMAP.label}
            active={basemapId !== DEFAULT_BASEMAP.id}
            title="Choose the map art under your factories"
            width={250}
          >
            <FilterHeading>Map art</FilterHeading>
            {BASEMAPS.map((t) => (
              <FilterOption
                key={t.id}
                kind="radio"
                testId={`basemap-option-${t.id}`}
                title={BASEMAP_HINT[t.id] ?? t.label}
                checked={basemapId === t.id}
                onSelect={() => pickBasemap(t.id)}
                label={
                  <span style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    <span>{t.label}</span>
                    {BASEMAP_HINT[t.id] && <span style={{ fontSize: 10.5, color: '#6B7280' }}>{BASEMAP_HINT[t.id]}</span>}
                  </span>
                }
              />
            ))}
          </FilterDropdown>
        )}
        <div style={{ flex: 1 }}></div>
        <span data-m-hide="" style={{ fontSize: 11, color: '#6B7280', display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap', flexShrink: 0 }}>
          <span style={{ width: 14, height: 0, borderTop: '2px dashed #F5A95B' }}></span>Hover a route to inspect its flow
        </span>
      </div>

      <SplitLayout
        id="map"
        style={{ flex: 1, minHeight: 0 }}
        right={{ defaultWidth: 316, minWidth: 200, maxWidth: 480, hideOnMobile: true }}
        panes={{
          main: (
            <div style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative', overflow: 'hidden', background: 'radial-gradient(circle at 50% 40%,#0F1318,#070809)' }}>
              {!showMap && (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 18, textAlign: 'center' }}>
                  <div style={{ width: 78, height: 78, borderRadius: 20, border: '1.5px dashed #2E343F', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#F5882E', fontSize: 30 }}>
                    ⬡
                  </div>
                  <div>
                    <div style={{ fontFamily: SG, fontWeight: 600, fontSize: 18, color: '#E7E9ED' }}>Drop your first factory on the map</div>
                    <div style={{ color: '#7B828D', marginTop: 6, maxWidth: 320 }}>Pins are placed manually. Each one is a factory you can fill with production lines.</div>
                  </div>
                  <button
                    onClick={openCreateFactory}
                    style={{ background: '#F5882E', color: '#120A03', border: 'none', borderRadius: 9, padding: '10px 18px', fontWeight: 600, cursor: 'pointer' }}
                  >
                    ＋ Place a factory
                  </button>
                  <button
                    data-testid="empty-draw-new-factory"
                    onClick={() => startTool({ kind: 'draw', intent: { kind: 'new' } })}
                    style={{ background: 'transparent', color: '#C2C8D2', border: '1px solid #2A2F39', borderRadius: 9, padding: '9px 16px', fontWeight: 500, cursor: 'pointer' }}
                  >
                    ⬡ Draw it on the map
                  </button>
                </div>
              )}

              {showMap && (
                <MapErrorBoundary key={world.id} onFailure={onMapFailure}>
                  <Suspense fallback={<MapCanvasFallback />}>
                    <MapCanvas
                      key={world.id}
                      cameras={cameras}
                      worldId={world.id}
                      visible={visible}
                      connections={connections}
                      facById={facById}
                      hoverPin={hoverPin}
                      hoverRoute={hoverRoute}
                      lockedPinId={lockedPinId}
                      setHoverPin={setHoverPin}
                      setHoverRoute={setHoverRoute}
                      onPinTap={onPinTap}
                      onPinOpen={openPinDetail}
                      onPinMove={onPinMove}
                      onPinDragStart={onPinDragStart}
                      onClearLock={clearLock}
                      openCreateFactory={openCreateFactory}
                      machineSource={machineSource}
                      machineCategories={machineCategories}
                      shapes={layers.boundaries ? visibleShapes : NO_SHAPES}
                      showPins={layers.icons}
                      networks={networksProp}
                      resourceNodes={nodesProp}
                      shapeTool={shapeTool}
                      onShapeDraft={setDraft}
                      onShapeFinished={onShapeFinished}
                      finishSignal={finishSignal}
                      onShapeTap={onShapeTap}
                      machineEmphasis={machineEmphasis}
                      unassignedKeys={unassignedKeys}
                      popupExtras={popupExtras}
                      onMachineShiftClick={onMachineShiftClick}
                      lineLinks={lineArrows}
                      focusCenter={auditReq?.center ? { ...auditReq.center, token: auditReq.token } : null}
                      basemap={basemapId}
                    />
                  </Suspense>
                </MapErrorBoundary>
              )}
              {showMap && !mapFailed && (
                <ShapeToolbar
                  mode={tool.kind}
                  intent={tool.kind === 'idle' ? null : tool.intent}
                  selected={
                    lockedFactory
                      ? { id: lockedFactory.id, name: lockedFactory.name, color: lockedFactory.color, hasShape: !!lockedShape?.polygon }
                      : null
                  }
                  hasSave={!!snapshot}
                  preview={preview}
                  problem={toolProblem}
                  canSave={canSave}
                  onDrawNew={() => startTool({ kind: 'draw', intent: { kind: 'new' } })}
                  onDrawShape={() => lockedFactory && startTool({ kind: 'draw', intent: { kind: 'attach', factoryId: lockedFactory.id } })}
                  onEditShape={() =>
                    lockedFactory && lockedShape?.polygon && startTool({ kind: 'edit', intent: { kind: 'edit', factoryId: lockedFactory.id }, polygon: lockedShape.polygon })
                  }
                  onClearShape={() => lockedFactory && void actions.clearShape(lockedFactory.id)}
                  onPinToCenter={() => lockedFactory && lockedShape?.polygon && actions.movePinToShapeCenter(lockedFactory.id, lockedShape.polygon)}
                  onFinish={() => setFinishSignal((n) => n + 1)}
                  onSave={saveEdit}
                  onCancel={stopTool}
                />
              )}
            </div>
          ),
          right: (
            <MapSidebar
              connMap={connMap}
              facById={facById}
              saveBalance={saveBalance}
              saveShapes={shapes}
              fromSave={
                lockedFactory && snapshot && (lockedShape?.polygon || lockedShape?.include.length || lockedShape?.exclude.length)
                  ? {
                      factoryId: lockedFactory.id,
                      snapshot,
                      floors: lockedFloors,
                      view: lockedView,
                      error: lockedError,
                      shapes,
                      floorFilter,
                      onFloorFilter: setFloorFilter,
                      lines: lockedLines,
                      linesError,
                      selectedLine: highlightedKeys ? lineHighlight : null,
                      onSelectLine: setLineHighlight,
                      lineState: lockedLineState,
                      split,
                      onSplit: setSplit,
                    }
                  : null
              }
            />
          ),
        }}
      />
    </div>
  );
}

function itemFactoryNets(world: World, item: string, mode: 'surplus' | 'deficit') {
  const rows: { id: string; name: string; color: string; net: number }[] = [];
  world.factories.forEach((f) => {
    const a = aggregate(f);
    const local = localInputByItem(f)[item] || 0;
    const net = (a.per[item]?.out || 0) + local - (a.per[item]?.in || 0);
    if (Math.abs(net) > 0.001) rows.push({ id: f.id, name: f.name, color: f.color, net });
  });
  // Prefer the section's polarity first, then magnitude — so deficits lead a deficit
  // expand and surpluses lead a surplus expand, while offsetting factories still appear
  // and the listed nets always sum to the world total.
  rows.sort((a, b) => {
    const aMatch = mode === 'surplus' ? a.net > 0 : a.net < 0;
    const bMatch = mode === 'surplus' ? b.net > 0 : b.net < 0;
    if (aMatch !== bMatch) return aMatch ? -1 : 1;
    return mode === 'surplus' ? b.net - a.net : a.net - b.net;
  });
  return rows;
}

function NetItemRow({
  item,
  net,
  mode,
  expanded,
  factories,
  onToggle,
  onFactoryClick,
}: {
  item: string;
  net: number;
  mode: 'surplus' | 'deficit';
  expanded: boolean;
  factories: { id: string; name: string; color: string; net: number }[];
  onToggle: () => void;
  onFactoryClick: (id: string) => void;
}) {
  const surplus = mode === 'surplus';
  return (
    <div
      style={{
        border: `1px solid ${surplus ? '#1B2A1E' : '#2A1B1B'}`,
        borderRadius: 7,
        overflow: 'hidden',
        background: surplus ? '#101510' : '#150F0F',
      }}
    >
      <div
        onClick={onToggle}
        style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '6px 8px', cursor: 'pointer' }}
      >
        <span style={{ width: 11, textAlign: 'center', color: '#5E646E', fontSize: 9 }}>{expanded ? '▾' : '▸'}</span>
        <ItemSquare item={item} />
        <span style={{ flex: 1, fontSize: 12, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{item}</span>
        <span style={{ fontFamily: MONO, fontSize: 11.5, color: surplus ? '#5BCB86' : '#E5604D' }}>
          {surplus ? '+' : ''}
          {fmt(net)}/m
        </span>
      </div>
      {expanded && (
        <div
          style={{
            borderTop: `1px solid ${surplus ? '#1B2A1E' : '#2A1B1B'}`,
            background: '#0B0C0F',
            padding: '7px 8px',
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
          }}
        >
          {factories.map((f) => {
            const positive = f.net > 0.001;
            return (
              <div
                key={f.id}
                onClick={() => onFactoryClick(f.id)}
                style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 7px', borderRadius: 6, background: '#0F1116', border: '1px solid #1A1E25', cursor: 'pointer' }}
              >
                <span style={{ width: 8, height: 8, borderRadius: 2, background: f.color, flex: '0 0 auto' }}></span>
                <span style={{ flex: 1, fontSize: 11.5, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.name}</span>
                <span style={{ fontFamily: MONO, fontSize: 11, color: positive ? '#5BCB86' : '#E5604D' }}>
                  {positive ? '+' : ''}
                  {fmt(f.net)}/m
                </span>
              </div>
            );
          })}
          {factories.length === 0 && <div style={{ fontSize: 11, color: '#5E646E', fontStyle: 'italic' }}>No factories</div>}
        </div>
      )}
    </div>
  );
}

type SidebarFromSave = {
  factoryId: string;
  snapshot: SnapshotHandle;
  /** Each member's floor, for the Floor viewer. */
  floors: FloorAssignment | null;
  view: FactorySaveView | null;
  error: string | null;
  shapes: WorldShapes;
  floorFilter: number | null;
  onFloorFilter: (i: number | null) => void;
  lines: FactoryLines | null;
  linesError: string | null;
  selectedLine: string | null;
  onSelectLine: (fingerprint: string | null) => void;
  lineState: FactoryLineState | null;
  split: SplitDraft | null;
  onSplit: (d: SplitDraft | null) => void;
};

function MapSidebar({
  connMap,
  facById,
  fromSave,
  saveBalance,
  saveShapes,
}: {
  connMap: Record<string, Conn>;
  facById: Record<string, Factory>;
  fromSave?: SidebarFromSave | null;
  /** Roadmap 4.2: the linked save's configured nets; the world panel uses them when present. */
  saveBalance?: SaveBalance | null;
  /** Factory shapes, so only a factory with save membership uses the save's figures. */
  saveShapes?: SidebarFromSave['shapes'] | null;
}) {
  const { st, up, openFactory } = useStore();
  const sidebarActions = useActions();
  const { openLocalInput, openRoute, removeLocalInput, removeRoute, reorderFlows, includeMachine, excludeMachine, clearMachineOverride, setFloorSettings } =
    sidebarActions;
  const world = useWorld();
  const facs = world.factories;
  const mfoc = st.mapLock ?? st.mapFocus;
  const lockedFactoryId = st.mapLock?.type === 'factory' ? st.mapLock.id : null;
  const [expandedNet, setExpandedNet] = useState<string | null>(null);

  let body: React.ReactNode;

  if (mfoc && mfoc.type === 'factory' && facById[mfoc.id]) {
    const f = facById[mfoc.id];
    const isLocked = lockedFactoryId === f.id;
    const agg = aggregate(f);
    const effAgg = aggregateEffective(world, f);
    // Roadmap 4.2: a factory with a shape in a save-linked world shows the save's figures, as the
    // factory screen does (configured rates).
    // worldBalance has an (empty) entry for every factory, so gate on actual save membership:
    // a planner-only factory keeps its planner figures.
    const fShape = saveShapes?.byId[f.id];
    const hasMembership = !!fShape && (!!fShape.polygon || fShape.include.length > 0 || fShape.exclude.length > 0);
    const saveGroup = hasMembership ? (saveBalance?.factories[f.id] ?? null) : null;
    const built = !!saveGroup && saveGroup.machines > 0;
    const sm = statusMeta(built && f.status === 'planned' ? 'operational' : f.status);
    const produced = saveGroup
      ? factoryBalance(saveGroup, saveBalance!.names).produced.map((n) => ({ item: n.item, out: n.produced }))
      : Object.keys(effAgg.per)
          .filter((i) => effAgg.per[i].out > 0.001)
          .map((i) => ({ item: i, out: effAgg.per[i].out }))
          .sort((a, b) => b.out - a.out);
    const flows = buildFlows(world, f);
    const imports = applyFlowOrder(
      flows.filter((fl) => fl.dir === 'import'),
      f.importOrder,
    );
    const exportFlows = applyFlowOrder(
      flows.filter((fl) => fl.dir === 'export'),
      f.exportOrder,
    );
    body = (
      <>
        <div style={{ height: 3, background: f.color }}></div>
        <div style={{ padding: '14px 16px 12px', borderBottom: '1px solid #161A21' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
            <span style={{ width: 9, height: 9, borderRadius: '50%', background: sm.color, boxShadow: `0 0 6px ${sm.color}`, flex: '0 0 auto' }}></span>
            <span style={{ fontFamily: SG, fontWeight: 600, fontSize: 16, flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.name}</span>
          </div>
          <div style={{ fontSize: 11, color: '#8A909A' }}>
            {sm.label} · {f.tier}
          </div>
        </div>
        <div style={{ display: 'flex', borderBottom: '1px solid #161A21' }}>
          <div style={{ flex: 1, padding: '10px 14px', borderRight: '1px solid #161A21' }}>
            <div style={{ fontSize: 9.5, letterSpacing: '.05em', textTransform: 'uppercase', color: '#5E646E' }}>Power{saveGroup ? ' · save' : ''}</div>
            <div data-testid="map-factory-power" style={{ fontFamily: MONO, fontWeight: 600, fontSize: 15, color: '#F5A95B', marginTop: 2 }}>{fmt(saveGroup ? saveGroup.powerMW : agg.power)} MW</div>
            {saveGroup && saveGroup.powerUnknown > 0 && (
              <div style={{ fontSize: 10, color: '#6B7280', marginTop: 2 }}>+ {saveGroup.powerUnknown} unknown</div>
            )}
          </div>
          <div style={{ flex: 1, padding: '10px 14px' }}>
            <div style={{ fontSize: 9.5, letterSpacing: '.05em', textTransform: 'uppercase', color: '#5E646E' }}>Machines{saveGroup ? ' · save' : ''}</div>
            <div data-testid="map-factory-machines" style={{ fontFamily: MONO, fontWeight: 600, fontSize: 15, color: '#E7E9ED', marginTop: 2 }}>{saveGroup ? saveGroup.machines : agg.machines}</div>
          </div>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px 14px' }}>
          <Suspense fallback={null}>
            <FactoryAuditTray
              worldId={world.id}
              factoryId={f.id}
              factories={facs}
              suggestions={fromSave && fromSave.factoryId === f.id ? fromSave.lines?.lines ?? null : null}
            />
          </Suspense>
          {fromSave && fromSave.factoryId === f.id && (
            <Suspense fallback={null}>
              <FloorViewer
                handle={fromSave.snapshot}
                worldId={world.id}
                factoryId={f.id}
                factoryName={f.name}
                view={fromSave.view}
                floors={fromSave.floors}
                floor={fromSave.floorFilter}
                onFloor={fromSave.onFloorFilter}
                previewHeight={240}
              />
            </Suspense>
          )}
          {fromSave && fromSave.factoryId === f.id && (
            <div style={{ border: '1px solid #1C2130', background: '#0D0F14', borderRadius: 9, padding: '10px 11px', marginBottom: 16 }}>
              <SectionLabel color="#F5D25B" mb={8}>
                From save
              </SectionLabel>
              <Suspense fallback={<div style={{ fontSize: 11, color: '#5E646E', fontStyle: 'italic' }}>Reading the save…</div>}>
                <FromSavePanel
                  factoryId={f.id}
                  factoryName={f.name}
                  view={fromSave.view}
                  error={fromSave.error}
                  hasShape={!!fromSave.shapes.byId[f.id]?.polygon}
                  floorSettings={fromSave.shapes.byId[f.id]?.floorSettings ?? { mode: 'auto' }}
                  factoryNames={Object.fromEntries(facs.map((x) => [x.id, x.name]))}
                  floorFilter={fromSave.floorFilter}
                  onFloorFilter={fromSave.onFloorFilter}
                  lines={fromSave.lines}
                  linesError={fromSave.linesError}
                  selectedLine={fromSave.selectedLine}
                  onSelectLine={fromSave.onSelectLine}
                  lineState={fromSave.lineState}
                  lineActions={sidebarActions}
                  split={fromSave.split}
                  onSplit={fromSave.onSplit}
                  onSetFloorSettings={(s) => void setFloorSettings(f.id, s)}
                  onInclude={(k) => void includeMachine(f.id, k)}
                  onExclude={(k) => void excludeMachine(f.id, k)}
                  onClearOverride={(k) => void clearMachineOverride(f.id, k)}
                />
              </Suspense>
            </div>
          )}
          <SectionLabel color="#5BCB86" mb={8}>
            Produced here <span style={{ color: '#5E646E' }}>{produced.length}</span>
          </SectionLabel>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 18 }}>
            {produced.map((x) => (
              <ProducedRow key={x.item} name={x.item} rate={'+' + fmt(x.out) + '/m'} />
            ))}
            {produced.length === 0 && (
              <div style={{ fontSize: 11, color: '#5E646E', fontStyle: 'italic' }}>
                {saveGroup ? 'Nothing produced by its machines in your save.' : 'Nothing produced yet — add a recipe.'}
              </div>
            )}
          </div>
          <SectionLabel color="#F5A95B" mb={8}>
            Imports <span style={{ color: '#5E646E' }}>{imports.length}</span>
            <span style={{ fontSize: 9 }}>↓ in</span>
          </SectionLabel>
          <div style={{ borderLeft: '2px solid #F5A95B33', paddingLeft: 10, marginBottom: 18 }}>
            <FlowList
              flows={imports}
              expandedFlow={st.expandedFlow}
              onToggle={(k) => up((s) => ({ expandedFlow: { ...s.expandedFlow, [k]: !s.expandedFlow[k] } }))}
              emptyText="No imports yet."
              onLegClick={(leg) => {
                if (leg.localInputId) openLocalInput(f.id, undefined, leg.localInputId);
                else if (leg.routeId) openRoute(leg.routeId, { readOnly: true });
                else if (leg.stationId && leg.vehicleId) {
                  const srcStation = world.stations?.find((s) => s.id === leg.stationId);
                  if (srcStation) openFactory(srcStation.homeFactoryId);
                }
              }}
              onLegDelete={(leg) => {
                if (leg.localInputId) removeLocalInput(f.id, leg.localInputId);
              }}
              canDeleteLeg={(leg) => !!leg.localInputId}
              legActionLabel={(leg) => (leg.localInputId ? 'Edit' : 'View')}
              onReorder={(orderedItems) => reorderFlows(f.id, 'import', orderedItems)}
            />
          </div>
          <SectionLabel color="#5BCB86" mb={8}>
            Exports <span style={{ color: '#5E646E' }}>{exportFlows.length}</span>
            <span style={{ fontSize: 9 }}>↑ out</span>
          </SectionLabel>
          <div style={{ borderLeft: '2px solid #5BCB8633', paddingLeft: 10 }}>
            <FlowList
              flows={exportFlows}
              expandedFlow={st.expandedFlow}
              onToggle={(k) => up((s) => ({ expandedFlow: { ...s.expandedFlow, [k]: !s.expandedFlow[k] } }))}
              emptyText="No exports yet."
              onLegClick={(leg) => {
                if (leg.routeId) openRoute(leg.routeId);
              }}
              onLegDelete={(leg) => {
                if (leg.routeId) removeRoute(leg.routeId);
              }}
              canDeleteLeg={(leg) => !!leg.routeId}
              flowHint={(fl) => {
                const supply = itemSupply(world, f, fl.item);
                const exported = itemExported(world, f, fl.item);
                const left = exportRemainder(world, f, fl.item);
                return (
                  <>
                    {fmt(exported)}/{fmt(supply)} exported
                    <span style={{ color: left < -0.001 ? '#E5604D' : '#8A909A' }}> · {fmt(Math.max(0, left))} left</span>
                  </>
                );
              }}
              onReorder={(orderedItems) => reorderFlows(f.id, 'export', orderedItems)}
            />
          </div>
        </div>
        <div style={{ padding: '12px 14px', borderTop: '1px solid #161A21' }}>
          {isLocked && (
            <div style={{ fontSize: 11, color: '#6B7280', marginBottom: 8 }}>
              Click again or double-click to open
            </div>
          )}
          <button
            onClick={() => openFactory(f.id)}
            style={{ width: '100%', background: '#F5882E', color: '#120A03', border: 'none', borderRadius: 8, padding: 9, fontWeight: 600, cursor: 'pointer', fontSize: 12.5 }}
          >
            Open factory →
          </button>
        </div>
      </>
    );
  } else if (mfoc && mfoc.type === 'route' && connMap[mfoc.key]) {
    const c = connMap[mfoc.key];
    const fa = facById[c.a];
    const fb = facById[c.b];
    let through = 0;
    c.items.forEach((r) => (through += r.rate));
    body = (
      <>
        <div style={{ height: 3, background: `linear-gradient(90deg,${fa.color},${fb.color})` }}></div>
        <div style={{ padding: '14px 16px 12px', borderBottom: '1px solid #161A21' }}>
          <div style={{ fontSize: 10, letterSpacing: '.06em', textTransform: 'uppercase', color: '#5E646E', marginBottom: 9 }}>Route flow</div>
          <div onClick={() => openFactory(fa.id)} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: fa.color, flex: '0 0 auto' }}></span>
            <span style={{ fontSize: 12.5, fontWeight: 500, flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{fa.name}</span>
          </div>
          <div style={{ color: '#5E646E', fontSize: 13, margin: '3px 0 3px 2px' }}>⇅</div>
          <div onClick={() => openFactory(fb.id)} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: fb.color, flex: '0 0 auto' }}></span>
            <span style={{ fontSize: 12.5, fontWeight: 500, flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{fb.name}</span>
          </div>
        </div>
        <div style={{ display: 'flex', borderBottom: '1px solid #161A21' }}>
          <div style={{ flex: 1, padding: '10px 14px', borderRight: '1px solid #161A21' }}>
            <div style={{ fontSize: 9.5, textTransform: 'uppercase', color: '#5E646E' }}>Flows</div>
            <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 15, color: '#E7E9ED', marginTop: 2 }}>{c.items.length}</div>
          </div>
          <div style={{ flex: 1, padding: '10px 14px' }}>
            <div style={{ fontSize: 9.5, textTransform: 'uppercase', color: '#5E646E' }}>Throughput</div>
            <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 15, color: '#F5A95B', marginTop: 2 }}>{fmt(through)}/m</div>
          </div>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px 14px' }}>
          <div style={{ fontSize: 10, letterSpacing: '.06em', textTransform: 'uppercase', color: '#8A909A', marginBottom: 9 }}>Items in transit</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {c.items.map((r, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 9, background: '#0F1116', border: '1px solid #20242D', borderRadius: 8, padding: '7px 9px' }}>
                <ItemSquare item={r.item} size={22} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.item}</div>
                  <div style={{ fontSize: 9.5, color: '#6B7280', display: 'flex', alignItems: 'center', gap: 5 }}>
                    <TransportBadge t={r.t || 'Belt'} pad="1px 4px" />
                    {facById[r.from].name.split(' ')[0]} → {facById[r.to].name.split(' ')[0]}
                  </div>
                </div>
                <span style={{ fontFamily: MONO, fontSize: 11.5, color: '#F5A95B' }}>{fmt(r.rate)}/m</span>
              </div>
            ))}
          </div>
        </div>
      </>
    );
  } else {
    let totalPower = 0;
    let powerUnknown = 0;
    let totalMachines = 0;
    let surplus: { item: string; net: number; cls?: string }[];
    let deficit: { item: string; net: number; cls?: string }[];
    let generationMW: number | null = null;
    if (saveBalance) {
      // Roadmap 4.2: a linked world's totals come from the save (configured rates).
      const sum = worldSummary(saveBalance, 6);
      totalPower = sum.powerMW;
      powerUnknown = sum.powerUnknown;
      totalMachines = sum.machines;
      generationMW = sum.generationMW;
      surplus = sum.surplus;
      deficit = sum.deficit;
    } else {
      const per = rollupWorld(world);
      facs.forEach((f) => {
        const a = aggregate(f);
        totalPower += a.power;
        totalMachines += a.machines;
      });
      const items = Object.keys(per).map((item) => ({ item, net: per[item].produced - per[item].consumed }));
      surplus = items.filter((x) => x.net > 0.001).sort((a, b) => b.net - a.net).slice(0, 6);
      deficit = items.filter((x) => x.net < -0.001).sort((a, b) => a.net - b.net).slice(0, 6);
    }
    const netsFor = (x: { item: string; cls?: string }, mode: 'surplus' | 'deficit') =>
      saveBalance && x.cls ? itemFactoryNetsFromSave(saveBalance, x.cls, mode, facs) : itemFactoryNets(world, x.item, mode);
    const toggleNet = (key: string) => setExpandedNet((cur) => (cur === key ? null : key));
    const focusFactory = (id: string) => up({ mapLock: { type: 'factory', id }, mapFocus: { type: 'factory', id } });
    const focusSaveFactory = (id: string) => {
      if (id !== UNASSIGNED_ID) focusFactory(id);
    };
    body = (
      <>
        <div style={{ padding: '14px 16px 12px', borderBottom: '1px solid #161A21' }}>
          <div style={{ fontFamily: SG, fontWeight: 600, fontSize: 15 }}>{world.name}</div>
          <div style={{ fontSize: 11, color: '#7B828D', marginTop: 2 }}>
            {facs.length} factories · {connectionCount(world, allocationShipments(world))} routes
          </div>
          {saveBalance && (
            <div data-testid="map-world-from-save" style={{ fontSize: 10.5, color: '#6B7280', marginTop: 4 }}>
              From save · configured rates{generationMW !== null && generationMW > 0 ? ` · ${fmt(generationMW)} MW generated` : ''}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', borderBottom: '1px solid #161A21' }}>
          <div style={{ flex: 1, padding: '10px 14px', borderRight: '1px solid #161A21' }}>
            <div style={{ fontSize: 9.5, textTransform: 'uppercase', color: '#5E646E' }}>Total draw</div>
            <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 15, color: '#F5A95B', marginTop: 2 }}>{fmt(totalPower)} MW</div>
            {powerUnknown > 0 && (
              <div data-testid="map-power-unknown" style={{ fontSize: 10, color: '#6B7280', marginTop: 2 }}>
                + {powerUnknown} unknown
              </div>
            )}
          </div>
          <div style={{ flex: 1, padding: '10px 14px' }}>
            <div style={{ fontSize: 9.5, textTransform: 'uppercase', color: '#5E646E' }}>Machines</div>
            <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 15, color: '#E7E9ED', marginTop: 2 }}>{totalMachines}</div>
          </div>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px 14px' }}>
          <SectionLabel color="#5BCB86" mb={8}>Top surplus</SectionLabel>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 16 }}>
            {surplus.map((x) => {
              const key = `surplus:${x.item}`;
              return (
                <NetItemRow
                  key={key}
                  item={x.item}
                  net={x.net}
                  mode="surplus"
                  expanded={expandedNet === key}
                  factories={expandedNet === key ? netsFor(x, 'surplus') : []}
                  onToggle={() => toggleNet(key)}
                  onFactoryClick={focusSaveFactory}
                />
              );
            })}
            {surplus.length === 0 && <div style={{ fontSize: 11, color: '#5E646E', fontStyle: 'italic' }}>None yet</div>}
          </div>
          <SectionLabel color="#E5604D" mb={8}>Top deficit</SectionLabel>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {deficit.map((x) => {
              const key = `deficit:${x.item}`;
              return (
                <NetItemRow
                  key={key}
                  item={x.item}
                  net={x.net}
                  mode="deficit"
                  expanded={expandedNet === key}
                  factories={expandedNet === key ? netsFor(x, 'deficit') : []}
                  onToggle={() => toggleNet(key)}
                  onFactoryClick={focusSaveFactory}
                />
              );
            })}
            {deficit.length === 0 && <div style={{ fontSize: 11, color: '#5E646E', fontStyle: 'italic' }}>All balanced</div>}
          </div>
        </div>
        <div style={{ padding: '11px 14px', borderTop: '1px solid #161A21', fontSize: 11, color: '#6B7280', display: 'flex', alignItems: 'center', gap: 7 }}>
          <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#F5882E', flex: '0 0 auto' }}></span>Hover a pin or route for details
        </div>
      </>
    );
  }

  return (
    <aside
      data-m-hide=""
      style={{ flex: 1, minHeight: 0, background: '#0B0C0F', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
    >
      {body}
    </aside>
  );
}
