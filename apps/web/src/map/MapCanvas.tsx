import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  LngLat,
  Map as MapLibreMap,
  Marker,
  Popup,
  type ExpressionSpecification,
  type GeoJSONSource,
  type LayerSpecification,
  type StyleSpecification,
} from 'maplibre-gl';
import { imageCornersMercatorUnit, worldToMercatorUnit, type PercentPoint } from '@satisfactories/geo';
import { initials } from '../data/gameData';
import type { Factory } from '../types';
import { MONO, SG } from '../components/bits';
import {
  clampRel,
  constrainView,
  defaultCamera,
  fitZoom,
  imageUnitRect,
  relToZoom,
  stepRel,
  zoomToRel,
  type MapCamera,
} from './camera';
import { MAP_CALIBRATION, MAP_IMAGE_URL } from './calibration';
import {
  buildRouteFeatures,
  clampPinPercent,
  flowDashSteps,
  mercatorUnitToPercent,
  percentToLngLat,
  type RouteSource,
} from './geojson';
import { fromLngLat, toLngLat } from './maplibre';
import { lineLinksGeoJSON, type LineLinkArrow } from './lineLinks';
import { warmMapImageCache, warmMapTileCache } from './offline';
import {
  BASEMAPS,
  basemapById,
  basemapMaxRelZoom,
  maplibreTileTemplate,
  offlineTileUrls,
  placePyramid,
  rewriteTileRequest,
  tileRequestTilesetId,
  tileSizeForPixelRatio,
  type PyramidPlacement,
  type Tileset,
} from './tiles';
import {
  MACHINE_CIRCLE_LAYER_ID,
  addMachineLayer,
  type MachineCategory,
  type MachineEmphasis,
  type MachineLayer,
  type PopupExtras,
} from './layers/machines';
import type { MachineSource } from './machineSource';
import type { HeavyNetworkKind, NetworkData, NetworkKind, ResourceNodePoint, WorldPointCm } from '@satisfactories/snapshot-store';
import type { HeavyNetwork } from './networkSource';
import {
  NETWORK_CLICK_LAYERS,
  NETWORK_HEAVY_SOURCE,
  NETWORK_LAYERS,
  NETWORK_LINES_SOURCE,
  NETWORK_STOPS_SOURCE,
  heavyNetworkGeoJSON,
  networkGeoJSON,
  networkPopupText,
} from './layers/networks';
import {
  RESOURCE_NODES_LAYER,
  RESOURCE_NODES_SOURCE,
  createExtractorNodeLookup,
  resourceNodeLayer,
  resourceNodePopupLines,
  resourceNodesGeoJSON,
  type NodeFilter,
} from './layers/resourceNodes';
import { createShapeDrawer, type ShapeDrawer } from './draw';
import { ringToWorld, shapesGeoJSON, worldToRing, type ShapeTool } from './shapes';

/**
 * Phase 2.1 Track 1b: the MapLibre map shell. Same behaviour as the old DOM/SVG map (pins, routes,
 * hover and lock, drag-to-move, per-world camera, 1–10× zoom), drawn on game world coordinates
 * through `MAP_CALIBRATION`.
 *
 * - Non-geographic projection: world → mercator unit square (`@satisfactories/geo`) →
 *   `MercatorCoordinate.toLngLat()`. The map image is an `image` source on the same corners.
 *   No rotation or pitch.
 * - Offline-safe: no remote style, tiles or glyphs (no `symbol` layers). Pins are DOM markers.
 * - D-P2a: pins stay stored as percent. They are converted at render time; a drag converts back to
 *   percent and goes through the existing `movePin` (a `legacyMutation`).
 *
 * - Track 2: the machine layer (`layers/machines.ts`) from the linked save's current snapshot,
 *   under the routes and the DOM pins. Its points come from `machineSource`, which the map screen
 *   starts before this chunk has loaded.
 *
 * Loaded lazily from `MapScreen`, so MapLibre is not in the startup bundle.
 */

const cal = MAP_CALIBRATION;
const IMAGE_RECT = imageUnitRect(cal);
/**
 * Each base map's tile pyramid and where it sits in MapLibre's grid. Empty (image only) for a
 * non-square calibration. One raster source and layer per base map; only the picked one is visible,
 * and MapLibre loads no tiles for a hidden layer.
 */
const PYRAMIDS: ReadonlyMap<string, { tileset: Tileset; placement: PyramidPlacement }> = new Map(
  BASEMAPS.flatMap((tileset) => {
    const placement = placePyramid(IMAGE_RECT, tileset.levels);
    return placement ? [[tileset.id, { tileset, placement }] as const] : [];
  }),
);
/** How far the map zooms on a base map pick: its art's detail, or 1000 % on the 2400 px image alone. */
function maxRelFor(basemap: string | null | undefined): number {
  const t = basemapById(basemap);
  return basemapMaxRelZoom(PYRAMIDS.has(t.id) ? t : null);
}

const tilesSourceId = (tilesetId: string) => `map-tiles-${tilesetId}`;
const isTilesSource = (sourceId: string | undefined) => !!sourceId && sourceId.startsWith('map-tiles-');
const lngLatOfPercent = (p: PercentPoint) => percentToLngLat(cal, p, toLngLat);

const EMPTY_ROUTES = { type: 'FeatureCollection' as const, features: [] };
/** The container's `data-network-*` feature counts, for tests. */
const HEAVY_DATASET_KEY: Record<HeavyNetworkKind, string> = { belt: 'networkBelts', pipe: 'networkPipes', power: 'networkPower' };
const SHAPES_SOURCE = 'factory-shapes';
const LINE_LINKS_SOURCE = 'line-links';
const SHAPES_FILL = 'factory-shapes-fill';
const SHAPES_LINE = 'factory-shapes-line';
const IDLE_TOOL: ShapeTool = { kind: 'idle' };

/**
 * Route widths in screen px. The old SVG used `vector-effect: non-scaling-stroke` (0.5 / 0.78 px,
 * hover 0.8 / 1.05), so lines stay hairline at every zoom; these are a touch wider because
 * MapLibre's antialiasing renders sub-pixel lines fainter than the browser's SVG did.
 */
const ROUTE_WIDTH = { base: 0.8, baseHover: 1.2, flow: 1.25, flowHover: 1.6 };
/** The old hit stroke was 2.6 % of the image side. */
const ROUTE_HIT_FRACTION = 0.026;
/** Flow dashes, in units of the flow line's width: the old 2 px dash, 4 px gap at width 1.25. */
const FLOW_DASH = 1.6;
const FLOW_GAP = 3.2;
const FLOW_STEPS = 8;
const FLOW_STEP_MS = 45;
const DASH_STEPS = flowDashSteps(FLOW_DASH, FLOW_GAP, FLOW_STEPS);

const ZOOM_ANIM_MS = 140;
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

export interface MapCanvasProps {
  cameras: Map<string, MapCamera>;
  worldId: string;
  visible: Factory[];
  connections: RouteSource[];
  facById: Record<string, Factory>;
  hoverPin: string | null;
  hoverRoute: string | null;
  lockedPinId: string | null;
  setHoverPin: (id: string | null) => void;
  setHoverRoute: (key: string | null) => void;
  /** A press on a pin that did not move it: lock it, or open it if already locked. */
  onPinTap: (id: string) => void;
  /** Double-click on a pin. */
  onPinOpen: (id: string) => void;
  /** A pin was dragged: new position in stored percent (already clamped). */
  onPinMove: (id: string, x: number, y: number) => void;
  onPinDragStart: () => void;
  onClearLock: () => void;
  openCreateFactory: () => void;
  /** The linked save's machine points, or null when the world has no save. */
  machineSource?: MachineSource | null;
  /** Machine categories to show (the filter chips). */
  machineCategories?: readonly MachineCategory[];
  /** Phase 2.2: saved factory outlines (world cm), for the factories the filters show. */
  shapes?: readonly { id: string; color: string; polygon: readonly WorldPointCm[] | null }[];
  /** The filter bar's Icons switch: false hides every factory pin. Defaults to true. */
  showPins?: boolean;
  /** Phase 2.2: drawing or editing an outline. */
  shapeTool?: ShapeTool;
  /** The outline being drawn or edited changed (world cm), or null when there is none yet. */
  onShapeDraft?: (polygon: WorldPointCm[] | null) => void;
  /** The polygon tool closed an outline (world cm). */
  onShapeFinished?: (polygon: WorldPointCm[]) => void;
  /** Bumped by the toolbar's Finish button: finish the outline being drawn, as Enter does. */
  finishSignal?: number;
  /** A click on a factory's outline (not on a machine or pin). */
  onShapeTap?: (factoryId: string) => void;
  /** Phase 2.2: the selected factory's members highlighted, the rest dimmed. */
  machineEmphasis?: MachineEmphasis | null;
  /** Phase 2.2: machines no factory owns, ringed. */
  unassignedKeys?: ReadonlySet<string> | null;
  /** Phase 2.2: membership buttons in the machine popup. */
  popupExtras?: PopupExtras | null;
  /** Phase 3: shift-click on a machine (the line split tool); the popup stays closed. */
  onMachineShiftClick?: ((key: string) => void) | null;
  /** Phase 3: arrows between the selected factory's confirmed lines. */
  lineLinks?: readonly LineLinkArrow[] | null;
  /** The Networks switches: the snapshot's rail, tube, truck and drone data, the belts and power
   *  lines once loaded (null until then), and which switches are on. */
  networks?: {
    data: NetworkData | null;
    heavy?: Partial<Record<HeavyNetworkKind, HeavyNetwork | null>>;
    shown: readonly NetworkKind[];
  } | null;
  /** The Nodes dropdown: the snapshot's resource nodes and which to draw. Also feeds the extractor popups. */
  resourceNodes?: { data: readonly ResourceNodePoint[] | null; filter: NodeFilter } | null;
  /** Phase 3 track 1c: center here (game cm) whenever `token` changes ("Show on map", "Draw a factory here"). */
  focusCenter?: { x: number; y: number; token: number } | null;
  /** The Base map dropdown's pick (a `basemap-tiles.json` id); null or an unknown id is the default. */
  basemap?: string | null;
}

function pt(e: MouseEvent | TouchEvent) {
  const t = (e as TouchEvent).touches?.[0] ?? (e as TouchEvent).changedTouches?.[0];
  if (t) return { x: t.clientX, y: t.clientY };
  const me = e as MouseEvent;
  return { x: me.clientX, y: me.clientY };
}

/** Screen-px width, wider for the hovered route. */
function hoverWidth(w: number, hoverKey?: string | null, wHover?: number): ExpressionSpecification | number {
  return hoverKey && wHover !== undefined ? (['case', ['==', ['get', 'key'], hoverKey], wHover, w] as ExpressionSpecification) : w;
}

/** Width that scales with the relative zoom (×1 at fit, ×4 at 4×): the route hit area, which the old SVG scaled with the map. */
function zoomScaled(zFit: number, w: number): ExpressionSpecification {
  return ['interpolate', ['exponential', 2], ['zoom'], zFit, w, zFit + 2, w * 4] as ExpressionSpecification;
}

/** The old radial vignette over the image, as a small image that moves with the map. */
function vignetteDataUrl(): string {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return 'data:,';
  // `radial-gradient(circle at 50% 45%, transparent 55%, rgba(11,12,15,.72))`: farthest-corner radius.
  const cx = size * 0.5;
  const cy = size * 0.45;
  const r = Math.hypot(size * 0.5, size * 0.55);
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  g.addColorStop(0, 'rgba(11,12,15,0)');
  g.addColorStop(0.55, 'rgba(11,12,15,0)');
  g.addColorStop(1, 'rgba(11,12,15,0.72)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return c.toDataURL('image/png');
}

function buildStyle(zFit: number, viewMin: number, basemapId: string): StyleSpecification {
  const coordinates = imageCornersMercatorUnit(cal).map(toLngLat) as [
    [number, number],
    [number, number],
    [number, number],
    [number, number],
  ];
  const layers: LayerSpecification[] = [
    {
      id: 'map-image',
      type: 'raster',
      source: 'map-image',
      // The old CSS filter: saturate(.78) brightness(.62) contrast(1.04).
      paint: { 'raster-saturation': -0.22, 'raster-brightness-max': 0.62, 'raster-contrast': 0.04, 'raster-fade-duration': 0 },
    },
    // The hi-res tiles over the 2400 px image, same look. They fade in as they arrive; until then
    // (or offline, or if the tileset isn't uploaded) the image underneath shows. One layer per base
    // map; the Base map dropdown switches which is visible.
    ...[...PYRAMIDS.keys()].map(
      (id) =>
        ({
          id: tilesSourceId(id),
          type: 'raster',
          source: tilesSourceId(id),
          layout: { visibility: id === basemapId ? 'visible' : 'none' },
          paint: { 'raster-saturation': -0.22, 'raster-brightness-max': 0.62, 'raster-contrast': 0.04, 'raster-fade-duration': 150 },
        }) satisfies LayerSpecification,
    ),
    { id: 'map-vignette', type: 'raster', source: 'map-vignette', paint: { 'raster-fade-duration': 0 } },
    // Phase 2.2: factory outlines, under the machine dots (which go in before the routes).
    {
      id: SHAPES_FILL,
      type: 'fill',
      source: SHAPES_SOURCE,
      paint: { 'fill-color': ['get', 'color'], 'fill-opacity': ['case', ['get', 'selected'], 0.2, 0.13] },
    },
    {
      id: SHAPES_LINE,
      type: 'line',
      source: SHAPES_SOURCE,
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['case', ['get', 'selected'], 2.6, 1.3],
        'line-opacity': ['case', ['get', 'selected'], 1, 0.75],
      },
    },
    // The Networks switches: above the outlines, below the machine dots (inserted before routes-base).
    ...NETWORK_LAYERS,
    // Resource nodes: above the networks, below the machine dots (an extractor's dot sits on its node).
    resourceNodeLayer(zFit),
    {
      id: 'routes-base',
      type: 'line',
      source: 'routes',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': ROUTE_WIDTH.base, 'line-opacity': 0.92 },
    },
    {
      id: 'routes-flow',
      type: 'line',
      source: 'routes',
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ROUTE_WIDTH.flow,
        'line-opacity': 0.95,
        'line-dasharray': DASH_STEPS[0],
      },
    },
    {
      id: 'routes-hit',
      type: 'line',
      source: 'routes',
      layout: { 'line-cap': 'round' },
      paint: { 'line-color': '#000', 'line-opacity': 0, 'line-width': zoomScaled(zFit, ROUTE_HIT_FRACTION * viewMin) },
    },
    // Phase 3: links between confirmed lines. Confirmed solid, suggested dashed; pipes blue.
    {
      id: 'line-links-confirmed',
      type: 'line',
      source: LINE_LINKS_SOURCE,
      filter: ['==', ['get', 'status'], 'confirmed'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['case', ['==', ['get', 'medium'], 'pipe'], '#5BA8F5', '#5BCB86'], 'line-width': 2.4, 'line-opacity': 0.95 },
    },
    {
      id: 'line-links-suggested',
      type: 'line',
      source: LINE_LINKS_SOURCE,
      filter: ['==', ['get', 'status'], 'suggested'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': '#F5D25B', 'line-width': 1.8, 'line-opacity': 0.85, 'line-dasharray': [2, 1.5] },
    },
  ];
  return {
    version: 8,
    sources: {
      'map-image': { type: 'image', url: new URL(MAP_IMAGE_URL, window.location.href).href, coordinates },
      ...Object.fromEntries(
        [...PYRAMIDS.values()].map(({ tileset, placement }) => [
          tilesSourceId(tileset.id),
          {
            type: 'raster' as const,
            tiles: [maplibreTileTemplate(window.location.origin, tileset)],
            tileSize: tileSizeForPixelRatio(window.devicePixelRatio || 1, tileset),
            minzoom: placement.minzoom,
            maxzoom: placement.maxzoom,
            // Only ask for tiles over the image: [west, south, east, north].
            bounds: [coordinates[0][0], coordinates[2][1], coordinates[2][0], coordinates[0][1]] as [number, number, number, number],
          },
        ]),
      ),
      'map-vignette': { type: 'image', url: vignetteDataUrl(), coordinates },
      routes: { type: 'geojson', data: EMPTY_ROUTES },
      [SHAPES_SOURCE]: { type: 'geojson', data: EMPTY_ROUTES },
      [LINE_LINKS_SOURCE]: { type: 'geojson', data: EMPTY_ROUTES },
      [NETWORK_LINES_SOURCE]: { type: 'geojson', data: EMPTY_ROUTES },
      [NETWORK_STOPS_SOURCE]: { type: 'geojson', data: EMPTY_ROUTES },
      [NETWORK_HEAVY_SOURCE.belt]: { type: 'geojson', data: EMPTY_ROUTES },
      [NETWORK_HEAVY_SOURCE.pipe]: { type: 'geojson', data: EMPTY_ROUTES },
      [NETWORK_HEAVY_SOURCE.power]: { type: 'geojson', data: EMPTY_ROUTES },
      [RESOURCE_NODES_SOURCE]: { type: 'geojson', data: EMPTY_ROUTES },
    },
    layers,
  };
}

const PinBody = memo(function PinBody({
  factory: f,
  hovered,
  locked,
  dragging,
  onHover,
  onOpen,
}: {
  factory: Factory;
  hovered: boolean;
  locked: boolean;
  dragging: boolean;
  onHover: (id: string | null) => void;
  onOpen: (id: string) => void;
}) {
  return (
    <div
      onMouseEnter={() => onHover(f.id)}
      onMouseLeave={() => onHover(null)}
      onDoubleClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpen(f.id);
      }}
      style={{ position: 'relative', width: 34, height: 34, cursor: 'pointer' }}
    >
      {f.status === 'operational' && (
        <span
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: '50%',
            background: f.color,
            animation: dragging ? 'none' : 'scPulse 2.4s ease-out infinite',
          }}
        />
      )}
      <span
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: '50%',
          background: f.color,
          border: `2px solid ${locked ? '#fff' : hovered ? '#fff' : 'rgba(255,255,255,.55)'}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: SG,
          fontWeight: 700,
          fontSize: 11,
          color: '#0C0D11',
          boxShadow: locked
            ? `0 3px 10px rgba(0,0,0,.5),0 0 0 5px ${f.color}88,0 0 0 8px rgba(255,255,255,.22)`
            : `0 3px 10px rgba(0,0,0,.5),0 0 0 ${hovered ? '4px' : '0px'} ${f.color}44`,
          transform: `scale(${locked ? 1.14 : hovered ? 1.12 : 1})`,
          transition: dragging ? 'none' : 'transform .12s',
        }}
      >
        {initials(f.name)}
      </span>
    </div>
  );
});

interface PinMarkerProps {
  map: MapLibreMap;
  factory: Factory;
  hovered: boolean;
  locked: boolean;
  dragging: boolean;
  /** A shape is being drawn: clicks go through the pin to the map. */
  passThrough: boolean;
  markers: MutableRefObject<Map<string, Marker>>;
  onPress: MutableRefObject<(e: MouseEvent | TouchEvent, id: string) => void>;
  onHover: (id: string | null) => void;
  onOpen: (id: string) => void;
}

/** One factory pin: a MapLibre DOM marker whose content is rendered by React through a portal. */
const PinMarker = memo(function PinMarker({ map, factory: f, hovered, locked, dragging, passThrough, markers, onPress, onHover, onOpen }: PinMarkerProps) {
  const [el] = useState(() => {
    const d = document.createElement('div');
    d.setAttribute('data-map-pin', '');
    d.setAttribute('data-pin-id', f.id);
    return d;
  });
  const id = f.id;

  useLayoutEffect(() => {
    const marker = new Marker({ element: el, anchor: 'center' }).setLngLat(lngLatOfPercent(f)).addTo(map);
    markers.current.set(id, marker);
    // Native listeners: the press must stop before MapLibre's own mousedown on the container starts a pan.
    const press = (e: MouseEvent | TouchEvent) => onPress.current(e, id);
    el.addEventListener('mousedown', press);
    el.addEventListener('touchstart', press, { passive: false });
    return () => {
      el.removeEventListener('mousedown', press);
      el.removeEventListener('touchstart', press);
      marker.remove();
      if (markers.current.get(id) === marker) markers.current.delete(id);
    };
    // Position updates are the next effect's job.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, el, id, markers, onPress]);

  useLayoutEffect(() => {
    if (!dragging) markers.current.get(id)?.setLngLat(lngLatOfPercent({ x: f.x, y: f.y }));
  }, [f.x, f.y, dragging, id, markers]);

  const active = hovered || locked;
  el.style.zIndex = active || dragging ? '30' : '22';
  el.style.pointerEvents = passThrough ? 'none' : '';
  el.style.opacity = passThrough ? '0.55' : '';

  return createPortal(
    <PinBody factory={f} hovered={hovered} locked={locked} dragging={dragging} onHover={onHover} onOpen={onOpen} />,
    el,
  );
});

const ctlButton: CSSProperties = {
  width: 32,
  height: 30,
  background: 'transparent',
  border: 'none',
  color: '#C2C8D2',
  fontSize: 17,
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
};

function ZoomControls({
  rel,
  onStep,
  onReset,
}: {
  rel: number;
  onStep: (dir: 1 | -1) => void;
  onReset: () => void;
}) {
  return (
    <div
      style={{
        position: 'absolute',
        right: 14,
        top: 14,
        display: 'flex',
        flexDirection: 'column',
        gap: 1,
        background: 'rgba(12,13,17,.85)',
        border: '1px solid #20242D',
        borderRadius: 9,
        overflow: 'hidden',
        backdropFilter: 'blur(6px)',
        zIndex: 38,
      }}
    >
      <button data-testid="map-zoom-in" onClick={() => onStep(1)} style={ctlButton}>
        ＋
      </button>
      <div
        data-testid="map-zoom-level"
        style={{ fontFamily: MONO, fontSize: 9.5, color: '#8A909A', textAlign: 'center', padding: '1px 0', borderTop: '1px solid #20242D', borderBottom: '1px solid #20242D' }}
      >
        {Math.round(rel * 100)}%
      </div>
      <button data-testid="map-zoom-out" onClick={() => onStep(-1)} style={ctlButton}>
        −
      </button>
      <button
        data-testid="map-zoom-reset"
        onClick={onReset}
        title="Reset"
        style={{ ...ctlButton, height: 26, borderTop: '1px solid #20242D', color: '#727A85', fontSize: 12 }}
      >
        ⤢
      </button>
    </div>
  );
}

export default function MapCanvas(props: MapCanvasProps) {
  const {
    cameras,
    worldId,
    visible,
    connections,
    facById,
    hoverPin,
    hoverRoute,
    lockedPinId,
    setHoverPin,
    setHoverRoute,
    onPinTap,
    onPinOpen,
    onPinMove,
    onPinDragStart,
    onClearLock,
    openCreateFactory,
    machineSource = null,
    machineCategories,
    shapes,
    showPins = true,
    shapeTool = IDLE_TOOL,
    machineEmphasis = null,
    unassignedKeys = null,
    popupExtras = null,
    onMachineShiftClick = null,
    lineLinks = null,
    networks = null,
    resourceNodes = null,
    focusCenter = null,
    basemap = null,
  } = props;
  // The picked base map; null (or an id that's gone) is the default.
  const basemapTileset = basemapById(basemap);
  const basemapPyramid = PYRAMIDS.get(basemapTileset.id) ?? null;
  const maxRel = maxRelFor(basemap);
  const toolActive = shapeTool.kind !== 'idle';
  const toolActiveRef = useRef(toolActive);
  toolActiveRef.current = toolActive;

  const containerRef = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [styleReady, setStyleReady] = useState(false);
  const [rel, setRel] = useState(() => cameras.get(worldId)?.zoom ?? 1);
  const [draggingPinId, setDraggingPinId] = useState<string | null>(null);
  const [zFit, setZFit] = useState(0);
  const [viewMin, setViewMin] = useState(0);

  const relRef = useRef(rel);
  const zFitRef = useRef(0);
  const maxRelRef = useRef(maxRel);
  const blockInteractionRef = useRef(false);
  const gesturingRef = useRef(false);
  const hoverRouteRef = useRef<string | null>(null);
  const markers = useRef(new Map<string, Marker>());

  // Latest props for long-lived MapLibre handlers.
  const latest = useRef(props);
  latest.current = props;

  // ---- Map lifecycle -------------------------------------------------------------------------
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const view = () => ({ w: container.clientWidth, h: container.clientHeight });
    const { w, h } = view();
    const z0 = fitZoom(IMAGE_RECT, w, h);
    zFitRef.current = z0;
    const saved = cameras.get(worldId) ?? defaultCamera(IMAGE_RECT);
    container.dataset.basemap = basemapById(latest.current.basemap).id;
    maxRelRef.current = maxRelFor(latest.current.basemap);
    relRef.current = clampRel(saved.zoom, maxRelRef.current);

    const m = new MapLibreMap({
      container,
      style: buildStyle(z0, Math.min(w, h), basemapById(latest.current.basemap).id),
      center: toLngLat(saved),
      zoom: relToZoom(relRef.current, z0),
      minZoom: Math.max(-2, z0),
      maxZoom: relToZoom(maxRelRef.current, z0),
      renderWorldCopies: false,
      attributionControl: false,
      // The tile source's template URL → the pyramid tile's real URL (see tiles.ts).
      transformRequest: (url, resourceType) => {
        if (resourceType !== 'Tile') return { url };
        const p = PYRAMIDS.get(tileRequestTilesetId(url) ?? '');
        return { url: (p && rewriteTileRequest(url, p.placement, p.tileset)) ?? url };
      },
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
      maxPitch: 0,
      fadeDuration: 0,
      // Today's clamp: 1× to the base map's maximum of fit, image edges never inside the view
      // (centred when smaller).
      transformConstrain: (lngLat, zoom) => {
        const { w: vw, h: vh } = view();
        const c = constrainView(IMAGE_RECT, vw, vh, fromLngLat(lngLat), zoom, maxRelRef.current);
        const [lng, lat] = toLngLat(c);
        return { center: new LngLat(lng, lat), zoom: c.zoom };
      },
    });
    m.touchZoomRotate.disableRotation();
    // One mouse-wheel notch (deltaY 120) zoomed ×1.16 before; MapLibre's scale per notch is
    // 2 / (1 + e^(−120·rate)), which is 1.16 at this rate. Trackpads keep MapLibre's own feel.
    m.scrollZoom.setWheelZoomRate(1 / 372);

    const syncZoom = () => {
      relRef.current = clampRel(zoomToRel(m.getZoom(), zFitRef.current), maxRelRef.current);
      setRel(relRef.current);
      container.dataset.zoomed = relRef.current > 1.001 ? 'true' : 'false';
    };
    const onResize = () => {
      const { w: vw, h: vh } = view();
      const zf = fitZoom(IMAGE_RECT, vw, vh);
      if (Math.abs(zf - zFitRef.current) < 1e-9) return;
      const lo = Math.max(-2, zf);
      const hi = relToZoom(maxRelRef.current, zf);
      // Keep min ≤ max at every step.
      if (zf > zFitRef.current) m.setMaxZoom(hi).setMinZoom(lo);
      else m.setMinZoom(lo).setMaxZoom(hi);
      zFitRef.current = zf;
      setZFit(zf);
      setViewMin(Math.min(vw, vh));
      m.jumpTo({ zoom: relToZoom(relRef.current, zf), center: m.getCenter() });
    };
    m.on('zoom', syncZoom);
    m.on('resize', onResize);
    m.on('movestart', () => {
      gesturingRef.current = true;
    });
    m.on('moveend', () => {
      gesturingRef.current = false;
    });
    m.once('style.load', () => setStyleReady(true));
    m.on('sourcedata', (e) => {
      if (e.sourceId === 'map-image' && e.isSourceLoaded && container.dataset.mapImage !== 'loaded') {
        container.dataset.mapImage = 'loaded';
        const src = latest.current.machineSource;
        if (src) container.dataset.imageMs = (performance.now() - src.startedAt).toFixed(0);
      }
    });
    // data-map-tiles: whether the picked base map's tiles have painted (reset when the pick changes).
    m.on('sourcedata', (e) => {
      if (isTilesSource(e.sourceId) && e.sourceId === tilesSourceId(container.dataset.basemap ?? '') && e.isSourceLoaded && e.tile) {
        container.dataset.mapTiles = 'loaded';
      }
    });
    // A missing or failed tile is not an error worth a console line per tile: the 2400 px image
    // shows through. Everything else keeps MapLibre's default (log it).
    m.on('error', (e) => {
      if (isTilesSource((e as { sourceId?: string }).sourceId)) {
        if (container.dataset.mapTiles !== 'loaded') container.dataset.mapTiles = 'error';
        return;
      }
      console.error(e.error);
    });
    container.dataset.zoomed = relRef.current > 1.001 ? 'true' : 'false';
    container.dataset.maxZoom = String(Math.round(maxRelRef.current * 100));

    setZFit(z0);
    setViewMin(Math.min(w, h));
    setMap(m);
    warmMapImageCache(MAP_IMAGE_URL);

    return () => {
      // Read the live camera so navigating away mid-gesture keeps the painted view, as before.
      const c = fromLngLat(m.getCenter());
      cameras.set(worldId, { zoom: relRef.current, u: c.u, v: c.v });
      m.remove();
      setMap(null);
      setStyleReady(false);
    };
  }, [cameras, worldId]);

  // ---- Base map (the Base map dropdown) -----------------------------------------------------
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !map || !styleReady) return;
    if (container.dataset.basemap !== basemapTileset.id) {
      container.dataset.basemap = basemapTileset.id;
      delete container.dataset.mapTiles;
    }
    for (const id of PYRAMIDS.keys()) {
      map.setLayoutProperty(tilesSourceId(id), 'visibility', id === basemapTileset.id ? 'visible' : 'none');
    }
    // Keep the picked base map's low levels for offline (once per base map per browser).
    if (basemapPyramid) warmMapTileCache(offlineTileUrls(window.location.origin, basemapTileset));
  }, [map, styleReady, basemapTileset, basemapPyramid]);

  // ---- Zoom cap (follows the base map) -------------------------------------------------------
  // Switching to a base map with a lower cap while zoomed past it eases back to that cap first, then
  // tightens MapLibre's limit; a higher cap just loosens it.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !map || maxRelRef.current === maxRel) return;
    let done = false;
    const apply = () => {
      if (done) return;
      done = true;
      maxRelRef.current = maxRel;
      container.dataset.maxZoom = String(Math.round(maxRel * 100));
      // MapLibre snaps the zoom down to the new limit if a gesture cut the ease short.
      map.setMaxZoom(relToZoom(maxRel, zFitRef.current));
    };
    const hi = relToZoom(maxRel, zFitRef.current);
    if (map.getZoom() <= hi + 1e-9) {
      apply();
      return;
    }
    map.once('moveend', apply);
    map.easeTo({ zoom: hi, duration: ZOOM_ANIM_MS, easing: easeOutCubic });
    // A newer pick mid-ease starts over from the ref (still the old cap); unmounting needs nothing.
    return () => {
      map.off('moveend', apply);
    };
  }, [map, maxRel]);

  // ---- Machine layer (Track 2) --------------------------------------------------------------
  const machineLayerRef = useRef<MachineLayer | null>(null);
  useEffect(() => {
    if (!map || !styleReady || !machineSource) return;
    const container = containerRef.current;
    const layer = addMachineLayer(map, {
      calibration: cal,
      fetchPoints: machineSource.fetchPoints,
      categories: latest.current.machineCategories,
      // Heatmap below 1.7×-ish, circles above, measured from this map's fit zoom (its 1×).
      baseZoom: zFitRef.current,
      // Under the routes; the pins are DOM markers and sit above everything.
      beforeId: 'routes-base',
    });
    machineLayerRef.current = layer;
    if (container) container.dataset.machines = 'loading';
    let alive = true;
    layer.ready.then(
      (s) => {
        if (!alive || !container) return;
        const dataAt = performance.now() - machineSource.startedAt;
        // The layer's data is in; time to the next fully rendered frame is what the person sees.
        map.once('idle', () => {
          if (!alive) return;
          container.dataset.machines = 'ready';
          container.dataset.machinePoints = String(s.points);
          container.dataset.machineReadyMs = (performance.now() - machineSource.startedAt).toFixed(0);
          container.dataset.machineQueryMs = s.queryMs.toFixed(0);
          container.dataset.machineBuildMs = s.buildMs.toFixed(0);
          const t = machineSource.timings;
          container.dataset.machineTimings = `opened ${t.openedMs?.toFixed(0)} ms, points ${t.pointsMs?.toFixed(0)} ms, data on map ${dataAt.toFixed(0)} ms`;
        });
        map.triggerRepaint();
      },
      () => {
        if (alive && container) container.dataset.machines = 'unavailable';
      },
    );
    return () => {
      alive = false;
      layer.remove();
      if (machineLayerRef.current === layer) machineLayerRef.current = null;
    };
  }, [map, styleReady, machineSource]);

  useEffect(() => {
    if (machineCategories) void machineLayerRef.current?.setCategories(machineCategories).catch(() => undefined);
  }, [machineCategories]);

  // Phase 2.2: membership emphasis, unassigned rings, popup buttons. `machineLayerKey` re-runs these
  // when the layer is (re)created.
  const machineLayerKey = machineSource ? `${styleReady}:${machineSource.saveIdentifier}` : '';
  useEffect(() => {
    machineLayerRef.current?.setEmphasis(machineEmphasis);
    // How many machines are bright, for tests (empty when nothing is emphasized).
    if (containerRef.current) containerRef.current.dataset.emphasis = machineEmphasis ? String(machineEmphasis.members.size) : '';
  }, [machineEmphasis, machineLayerKey, map]);
  useEffect(() => {
    machineLayerRef.current?.setUnassigned(unassignedKeys);
  }, [unassignedKeys, machineLayerKey, map]);
  useEffect(() => {
    machineLayerRef.current?.setPopupExtras(popupExtras);
  }, [popupExtras, machineLayerKey, map]);
  useEffect(() => {
    machineLayerRef.current?.setShiftClick(onMachineShiftClick);
  }, [onMachineShiftClick, machineLayerKey, map]);
  useEffect(() => {
    if (!map || !styleReady) return;
    const src = map.getSource(LINE_LINKS_SOURCE) as GeoJSONSource | undefined;
    const fc = lineLinksGeoJSON(lineLinks ?? [], cal, toLngLat);
    src?.setData(fc as never);
    if (containerRef.current) containerRef.current.dataset.lineLinks = String(fc.features.filter((f) => f.properties.part === 'shaft').length);
  }, [map, styleReady, lineLinks]);
  const networkData = networks?.data ?? null;
  const networkShown = networks?.shown.join(',') ?? '';
  useEffect(() => {
    if (!map || !styleReady) return;
    const shown = new Set(networkShown ? (networkShown.split(',') as NetworkKind[]) : []);
    const { lines, stops } = networkGeoJSON(networkData, shown, cal, toLngLat);
    (map.getSource(NETWORK_LINES_SOURCE) as GeoJSONSource | undefined)?.setData(lines as never);
    (map.getSource(NETWORK_STOPS_SOURCE) as GeoJSONSource | undefined)?.setData(stops as never);
    // Feature counts, for tests.
    if (containerRef.current) {
      containerRef.current.dataset.networkLines = String(lines.features.length);
      containerRef.current.dataset.networkStops = String(stops.features.length);
    }
  }, [map, styleReady, networkData, networkShown]);
  // Belts, pipes (with pumps and valves as dots) and power lines (with the poles as dots): each built once when loaded, sent to the map when its switch turns on,
  // and cleared when it turns off. Other switches flipping doesn't touch them.
  const heavyBelt = networks?.heavy?.belt ?? null;
  const heavyPipe = networks?.heavy?.pipe ?? null;
  const heavyPower = networks?.heavy?.power ?? null;
  const beltLines = useMemo(() => (heavyBelt ? heavyNetworkGeoJSON(heavyBelt.paths, cal, toLngLat) : null), [heavyBelt]);
  const pipeLines = useMemo(() => (heavyPipe ? heavyNetworkGeoJSON(heavyPipe.paths, cal, toLngLat, heavyPipe.poles) : null), [heavyPipe]);
  const powerLines = useMemo(() => (heavyPower ? heavyNetworkGeoJSON(heavyPower.paths, cal, toLngLat, heavyPower.poles) : null), [heavyPower]);
  const beltOn = networkShown.split(',').includes('belt');
  const pipeOn = networkShown.split(',').includes('pipe');
  const powerOn = networkShown.split(',').includes('power');
  const setHeavy = useCallback(
    (kind: HeavyNetworkKind, fc: { features: unknown[] } | null) => {
      if (!map) return;
      (map.getSource(NETWORK_HEAVY_SOURCE[kind]) as GeoJSONSource | undefined)?.setData((fc ?? EMPTY_ROUTES) as never);
      // Feature counts, for tests.
      if (containerRef.current) containerRef.current.dataset[HEAVY_DATASET_KEY[kind]] = String(fc?.features.length ?? 0);
    },
    [map],
  );
  useEffect(() => {
    if (styleReady) setHeavy('belt', beltOn ? beltLines : null);
  }, [styleReady, setHeavy, beltLines, beltOn]);
  useEffect(() => {
    if (styleReady) setHeavy('pipe', pipeOn ? pipeLines : null);
  }, [styleReady, setHeavy, pipeLines, pipeOn]);
  useEffect(() => {
    if (styleReady) setHeavy('power', powerOn ? powerLines : null);
  }, [styleReady, setHeavy, powerLines, powerOn]);
  const nodeData = resourceNodes?.data ?? null;
  const nodeFilter = resourceNodes?.filter ?? null;
  useEffect(() => {
    if (!map || !styleReady) return;
    const fc = nodeFilter ? resourceNodesGeoJSON(nodeData, nodeFilter, cal, toLngLat) : { type: 'FeatureCollection' as const, features: [] };
    (map.getSource(RESOURCE_NODES_SOURCE) as GeoJSONSource | undefined)?.setData(fc as never);
    if (containerRef.current) containerRef.current.dataset.resourceNodes = String(fc.features.length);
  }, [map, styleReady, nodeData, nodeFilter]);
  // The extractor popup's Resource and Purity rows read the same nodes.
  useEffect(() => {
    machineLayerRef.current?.setExtractorInfo(nodeData ? createExtractorNodeLookup(nodeData) : null);
  }, [nodeData, machineLayerKey, map]);
  useEffect(() => {
    if (!map || !focusCenter) return;
    const rel = clampRel(Math.max(relRef.current, 4), maxRelRef.current);
    map.easeTo({ center: toLngLat(worldToMercatorUnit(cal, focusCenter)), zoom: relToZoom(rel, zFitRef.current), duration: ZOOM_ANIM_MS, easing: easeOutCubic });
    if (containerRef.current) containerRef.current.dataset.focusToken = String(focusCenter.token);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, focusCenter?.token]);
  useEffect(() => {
    machineLayerRef.current?.setInteractive(!toolActive);
  }, [toolActive, machineLayerKey, map]);

  // ---- Factory shapes (Phase 2.2) ------------------------------------------------------------
  const hiddenShapeId = shapeTool.kind === 'edit' ? shapeTool.hideFactoryId : null;
  useEffect(() => {
    if (!map || !styleReady) return;
    const src = map.getSource(SHAPES_SOURCE) as GeoJSONSource | undefined;
    const fc = shapesGeoJSON(shapes ?? [], cal, toLngLat, lockedPinId, hiddenShapeId);
    src?.setData(fc as never);
    if (containerRef.current) containerRef.current.dataset.shapes = String(fc.features.length);
  }, [map, styleReady, shapes, lockedPinId, hiddenShapeId]);

  const drawerRef = useRef<ShapeDrawer | null>(null);
  useEffect(() => {
    if (!map || !styleReady) return;
    const drawer = createShapeDrawer(map, {
      onChange: (ring) => latest.current.onShapeDraft?.(ring ? ringToWorld(cal, ring, fromLngLat) : null),
      onFinish: (ring) => latest.current.onShapeFinished?.(ringToWorld(cal, ring, fromLngLat)),
    });
    drawerRef.current = drawer;
    return () => {
      drawer.destroy();
      if (drawerRef.current === drawer) drawerRef.current = null;
    };
  }, [map, styleReady]);

  const toolToken = shapeTool.kind === 'idle' ? -1 : shapeTool.token;
  useEffect(() => {
    const drawer = drawerRef.current;
    const container = containerRef.current;
    if (!drawer || !map) return;
    const tool = latest.current.shapeTool ?? IDLE_TOOL;
    if (container) container.dataset.shapeTool = tool.kind;
    if (tool.kind === 'draw') drawer.draw(tool.color);
    else if (tool.kind === 'edit') {
      try {
        drawer.edit(worldToRing(cal, tool.polygon, toLngLat), tool.color);
      } catch (err) {
        console.error('[shapes] could not load the outline for editing', err);
      }
    } else drawer.stop();
    if (tool.kind !== 'idle') map.getCanvas().focus();
  }, [map, styleReady, shapeTool.kind, toolToken]);

  const finishSignal = props.finishSignal ?? 0;
  useEffect(() => {
    if (finishSignal > 0) drawerRef.current?.finish();
  }, [finishSignal]);

  // Enter finishes a drawing from anywhere on the page (Terra Draw only hears the map canvas).
  useEffect(() => {
    if (shapeTool.kind !== 'draw' || !map) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.target === map.getCanvas()) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('input, textarea, select, button')) return;
      e.preventDefault();
      drawerRef.current?.finish();
    };
    window.addEventListener('keyup', onKey);
    return () => window.removeEventListener('keyup', onKey);
  }, [map, shapeTool.kind]);

  // ---- Route hover and background click ------------------------------------------------------
  useEffect(() => {
    if (!map) return;
    const canvas = map.getCanvas();
    const setRoute = (key: string | null) => {
      if (hoverRouteRef.current === key) return;
      hoverRouteRef.current = key;
      canvas.style.cursor = key ? 'pointer' : '';
      latest.current.setHoverRoute(key);
    };
    const onMove = (e: { features?: { properties: Record<string, unknown> }[] }) => {
      const key = e.features?.[0]?.properties.key;
      setRoute(typeof key === 'string' ? key : null);
    };
    const onLeave = () => setRoute(null);
    const onClick = (e: { originalEvent: MouseEvent; point: { x: number; y: number } }) => {
      if (toolActiveRef.current) return;
      const t = e.originalEvent.target as HTMLElement | null;
      if (t?.closest?.('[data-map-pin]')) return;
      const at: [number, number] = [e.point.x, e.point.y];
      if (map.getLayer('routes-hit') && map.queryRenderedFeatures(at, { layers: ['routes-hit'] }).length) return;
      // A machine click opens its popup and keeps the selection (the popup acts on it).
      if (map.getLayer(MACHINE_CIRCLE_LAYER_ID) && map.queryRenderedFeatures(at, { layers: [MACHINE_CIRCLE_LAYER_ID] }).length) return;
      // A network line or stop: a one-line popup. Lines are thin, so look a few px around the click.
      const box: [[number, number], [number, number]] = [
        [at[0] - 4, at[1] - 4],
        [at[0] + 4, at[1] + 4],
      ];
      // A resource node: what it holds, its purity and what mines it.
      const node = map.getLayer(RESOURCE_NODES_LAYER) ? map.queryRenderedFeatures(box, { layers: [RESOURCE_NODES_LAYER] })[0] : undefined;
      const nodeLines = node ? resourceNodePopupLines(node.properties as never) : [];
      if (nodeLines.length) {
        const body = document.createElement('div');
        body.dataset.testid = 'resource-node-popup';
        nodeLines.forEach((line, i) => {
          const el = document.createElement('div');
          el.textContent = line;
          if (i === 0) el.style.fontWeight = '600';
          body.append(el);
        });
        new Popup({ className: 'machine-popup', maxWidth: '300px', closeButton: true, focusAfterOpen: false })
          .setLngLat((node!.geometry as unknown as { coordinates: [number, number] }).coordinates)
          .setDOMContent(body)
          .addTo(map);
        return;
      }
      const netLayers = NETWORK_CLICK_LAYERS.filter((id) => map.getLayer(id));
      const net = netLayers.length ? map.queryRenderedFeatures(box, { layers: netLayers })[0] : undefined;
      const netText = net ? networkPopupText(net.properties as never) : null;
      if (netText) {
        const body = document.createElement('div');
        body.textContent = netText;
        body.dataset.testid = 'network-popup';
        new Popup({ className: 'machine-popup', maxWidth: '300px', closeButton: true, focusAfterOpen: false })
          .setLngLat(map.unproject(at))
          .setDOMContent(body)
          .addTo(map);
        return;
      }
      const shape = map.getLayer(SHAPES_FILL) ? map.queryRenderedFeatures(at, { layers: [SHAPES_FILL] })[0] : undefined;
      const shapeId = shape?.properties?.id;
      if (typeof shapeId === 'string' && latest.current.onShapeTap) {
        latest.current.onShapeTap(shapeId);
        return;
      }
      latest.current.onClearLock();
    };
    map.on('mousemove', 'routes-hit', onMove);
    map.on('mouseleave', 'routes-hit', onLeave);
    map.on('click', onClick);
    const onNodeEnter = () => {
      if (!toolActiveRef.current) canvas.style.cursor = 'pointer';
    };
    const onNodeLeave = () => {
      if (!hoverRouteRef.current) canvas.style.cursor = '';
    };
    map.on('mouseenter', RESOURCE_NODES_LAYER, onNodeEnter);
    map.on('mouseleave', RESOURCE_NODES_LAYER, onNodeLeave);
    return () => {
      map.off('mousemove', 'routes-hit', onMove);
      map.off('mouseleave', 'routes-hit', onLeave);
      map.off('click', onClick);
      map.off('mouseenter', RESOURCE_NODES_LAYER, onNodeEnter);
      map.off('mouseleave', RESOURCE_NODES_LAYER, onNodeLeave);
    };
  }, [map]);

  // ---- Route data, widths, hover -------------------------------------------------------------
  const routeInputs = useRef({ connections, facById });
  routeInputs.current = { connections, facById };

  const pushRoutes = useCallback(
    (overrides?: Record<string, PercentPoint>) => {
      const src = map?.getSource('routes') as GeoJSONSource | undefined;
      if (!src) return;
      const { connections: cs, facById: fb } = routeInputs.current;
      src.setData(buildRouteFeatures(cs, fb, cal, toLngLat, overrides));
    },
    [map],
  );

  useEffect(() => {
    if (!styleReady || draggingPinId) return;
    pushRoutes();
  }, [styleReady, connections, facById, draggingPinId, pushRoutes]);

  useEffect(() => {
    if (!map || !styleReady) return;
    map.setPaintProperty('routes-base', 'line-width', hoverWidth(ROUTE_WIDTH.base, hoverRoute, ROUTE_WIDTH.baseHover));
    map.setPaintProperty('routes-base', 'line-opacity', hoverRoute ? ['case', ['==', ['get', 'key'], hoverRoute], 1, 0.92] : 0.92);
    map.setPaintProperty('routes-flow', 'line-width', hoverWidth(ROUTE_WIDTH.flow, hoverRoute, ROUTE_WIDTH.flowHover));
    map.setPaintProperty('routes-hit', 'line-width', zoomScaled(zFit, ROUTE_HIT_FRACTION * viewMin));
  }, [map, styleReady, zFit, viewMin, hoverRoute]);

  // The old `scFlow` dash animation, paused while the camera moves (as before) and while there are no routes.
  const hasRoutes = connections.length > 0;
  useEffect(() => {
    if (!map || !styleReady || !hasRoutes) return;
    let raf = 0;
    let last = -1;
    const start = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (gesturingRef.current) return;
      const step = Math.floor((now - start) / FLOW_STEP_MS) % FLOW_STEPS;
      if (step === last) return;
      last = step;
      map.setPaintProperty('routes-flow', 'line-dasharray', DASH_STEPS[step]);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [map, styleReady, hasRoutes]);

  // ---- Pins: hover, press, drag --------------------------------------------------------------
  const onPinHover = useCallback(
    (id: string | null) => {
      if (blockInteractionRef.current) return;
      setHoverPin(id);
    },
    [setHoverPin],
  );

  const onPress = useRef<(e: MouseEvent | TouchEvent, id: string) => void>(() => {});
  onPress.current = (e, id) => {
    if (!map || !containerRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const container = containerRef.current;
    const f = facById[id];
    const p0 = pt(e);
    const drag = { id, moved: false, pos: { x: f?.x ?? 50, y: f?.y ?? 50 } };
    let raf = 0;
    blockInteractionRef.current = true;
    setDraggingPinId(id);
    onPinDragStart();

    const move = (ev: MouseEvent | TouchEvent) => {
      if (ev.cancelable) ev.preventDefault();
      const p = pt(ev);
      if (Math.abs(p.x - p0.x) + Math.abs(p.y - p0.y) > 3) drag.moved = true;
      const r = container.getBoundingClientRect();
      const lngLat = map.unproject([p.x - r.left - container.clientLeft, p.y - r.top - container.clientTop]);
      drag.pos = clampPinPercent(mercatorUnitToPercent(cal, fromLngLat(lngLat)));
      markers.current.get(id)?.setLngLat(lngLatOfPercent(drag.pos));
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0;
          pushRoutes({ [id]: drag.pos });
        });
      }
    };

    const finish = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', finish);
      window.removeEventListener('touchmove', move);
      window.removeEventListener('touchend', finish);
      window.removeEventListener('touchcancel', finish);
      cancelAnimationFrame(raf);
      blockInteractionRef.current = false;
      setDraggingPinId(null);
      if (drag.moved) latest.current.onPinMove(id, drag.pos.x, drag.pos.y);
      else latest.current.onPinTap(id);
    };

    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', finish);
    window.addEventListener('touchmove', move, { passive: false });
    window.addEventListener('touchend', finish);
    window.addEventListener('touchcancel', finish);
  };

  // ---- Zoom buttons --------------------------------------------------------------------------
  const stepZoom = useCallback(
    (dir: 1 | -1) => {
      if (!map) return;
      const target = stepRel(relRef.current, dir, maxRelRef.current);
      map.easeTo({ zoom: relToZoom(target, zFitRef.current), duration: ZOOM_ANIM_MS, easing: easeOutCubic });
    },
    [map],
  );
  const resetCamera = useCallback(() => {
    if (!map) return;
    const c = defaultCamera(IMAGE_RECT);
    map.easeTo({ center: toLngLat(c), zoom: relToZoom(1, zFitRef.current), duration: ZOOM_ANIM_MS, easing: easeOutCubic });
  }, [map]);

  return (
    <>
      <div
        ref={containerRef}
        data-map-canvas=""
        data-testid="map-canvas"
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: 12,
          overflow: 'hidden',
          border: '1px solid #1C2027',
          touchAction: 'none',
        }}
      />
      {map &&
        showPins &&
        visible.map((f) => (
          <PinMarker
            key={f.id}
            map={map}
            factory={f}
            hovered={hoverPin === f.id}
            locked={lockedPinId === f.id}
            dragging={draggingPinId === f.id}
            passThrough={toolActive}
            markers={markers}
            onPress={onPress}
            onHover={onPinHover}
            onOpen={onPinOpen}
          />
        ))}
      <ZoomControls rel={rel} onStep={stepZoom} onReset={resetCamera} />
      {basemapPyramid && basemapTileset.attribution && (
        <div
          data-testid="map-attribution"
          style={{
            position: 'absolute',
            left: 10,
            bottom: 6,
            maxWidth: 'calc(100% - 150px)',
            fontFamily: MONO,
            fontSize: 9.5,
            lineHeight: 1.3,
            color: 'rgba(214,218,226,.5)',
            textShadow: '0 1px 2px rgba(0,0,0,.8)',
            pointerEvents: 'none',
            zIndex: 5,
          }}
        >
          {basemapTileset.attribution}
        </div>
      )}
      <button
        onClick={openCreateFactory}
        style={{
          position: 'absolute',
          right: 16,
          bottom: 14,
          background: '#F5882E',
          color: '#120A03',
          border: 'none',
          borderRadius: 9,
          padding: '10px 15px',
          fontWeight: 600,
          cursor: 'pointer',
          boxShadow: '0 6px 18px rgba(245,136,46,.32)',
        }}
      >
        ＋ Factory
      </button>
    </>
  );
}
