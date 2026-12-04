// Phase 2.1 §3b: the machine dot layer. A heatmap per category when zoomed out, category-coloured
// circles when zoomed in, and an HTML popup on click. No text layers (offline: no glyphs).
import { MercatorCoordinate, Popup, type GeoJSONSource, type Map as MapLibreMap, type MapLayerMouseEvent } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Calibration, MercatorUnitPoint } from '@satisfactories/geo';
import type { BuildablePoint } from '@satisfactories/snapshot-store';
import {
  DEFAULT_MACHINE_CATEGORIES,
  MACHINE_CATEGORIES,
  MACHINE_CATEGORY_COLORS,
  buildMachinesGeoJSON,
  machineLngLat,
  machinePopupModel,
  type MachineCategory,
  type ToLngLat,
} from './machinesData';
import './machines.css';
import type { ExtractorNodeInfo } from './resourceKinds';

export * from './machinesData';

export const MACHINE_SOURCE_ID = 'machines';
export const MACHINE_CIRCLE_LAYER_ID = 'machines-circle';
/** Phase 2.2: rings on machines no factory owns (own small source, so the main layer isn't redrawn). */
export const UNASSIGNED_SOURCE_ID = 'machines-unassigned';
export const UNASSIGNED_LAYER_ID = 'machines-unassigned-ring';
export const machineHeatLayerId = (c: MachineCategory) => `machines-heat-${c}`;

/** MapLibre's own mercator → lngLat (the handoff's projection trick). */
export const mercatorUnitToLngLat: ToLngLat = (m: MercatorUnitPoint) => {
  const ll = new MercatorCoordinate(m.u, m.v).toLngLat();
  return [ll.lng, ll.lat];
};

export type MachineLayerStats = {
  points: number;
  /** Time spent in `fetchPoints`, summed over the categories loaded so far. */
  queryMs: number;
  /** Time spent building GeoJSON and handing it to the source, last build. */
  buildMs: number;
};

export type MachineLayerOptions = {
  calibration: Calibration;
  /**
   * Loads points for categories the layer doesn't hold yet, normally
   * `(cats) => store.buildablePoints(snapshotId, cats)`. Called once for the initial categories and
   * again only when a toggle turns on a category that was never loaded.
   */
  fetchPoints: (categories: MachineCategory[]) => Promise<BuildablePoint[]>;
  /** Categories shown at first. Defaults to production, extractor, generator, station. */
  categories?: readonly MachineCategory[];
  /**
   * The zoom at which the whole map image fits (the shell's 1×). Heatmaps show below
   * `baseZoom + 1`, circles from there up. Defaults to `map.getMinZoom()`.
   */
  baseZoom?: number;
  /** Insert the layers below this layer id (e.g. the routes line layer). */
  beforeId?: string;
  /** Replaces the default `MercatorCoordinate` conversion (tests). */
  toLngLat?: ToLngLat;
};

/**
 * Phase 2.2: which machines to draw attention to. Members of the selected factory stay bright, every
 * other dot dims; members not on the chosen floor dim too (less than the non-members).
 */
export type MachineEmphasis = {
  members: ReadonlySet<string>;
  /** Members to dim because they are not on the floor the filter picked. */
  offFloor: ReadonlySet<string>;
  /** Phase 3: members ringed in blue (part B of a line split). */
  partB?: ReadonlySet<string>;
};

/** The node under an extractor (null for other machines, or before the nodes have loaded). */
export type ExtractorInfo = (point: BuildablePoint) => ExtractorNodeInfo | null;

/** Extra popup content (the factory membership buttons). `close` closes the popup. */
export type PopupExtras = (point: BuildablePoint, close: () => void) => HTMLElement | null;

export type MachineLayer = {
  /** Resolves once the initial categories are on the map. */
  ready: Promise<MachineLayerStats>;
  /** Show exactly these categories, loading any that were never fetched. */
  setCategories(categories: readonly MachineCategory[]): Promise<MachineLayerStats>;
  categories(): MachineCategory[];
  stats(): MachineLayerStats;
  /** Opens the popup for a point (also what a click does). */
  openPopup(point: BuildablePoint): void;
  /** Phase 2.2: highlight a factory's members and dim the rest; null shows every dot as normal. */
  setEmphasis(emphasis: MachineEmphasis | null): void;
  /** Phase 2.2: ring these machines (unassigned); null hides the rings. */
  setUnassigned(keys: ReadonlySet<string> | null): void;
  /** Phase 2.2: what the popup shows under the machine details. */
  setPopupExtras(fn: PopupExtras | null): void;
  /** Resource nodes: the node under an extractor, for the popup's Resource and Purity rows. */
  setExtractorInfo(fn: ExtractorInfo | null): void;
  /** Phase 3: a shift-click goes here instead of opening the popup (null = popup as usual). */
  setShiftClick(fn: ((key: string) => void) | null): void;
  /** Phase 2.2: while a shape is being drawn, clicks on dots must not open popups. */
  setInteractive(on: boolean): void;
  remove(): void;
};

/** Opacity factor for a dot under emphasis: members, members off the chosen floor, the rest. */
const EMPHASIS = { member: 1, offFloor: 0.28, other: 0.14 };

const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

function whenStyleLoaded(map: MapLibreMap): Promise<void> {
  return map.isStyleLoaded() ? Promise.resolve() : new Promise((resolve) => map.once('load', () => resolve()));
}

/**
 * Adds the machine layer to `map`. One GeoJSON source holds every loaded point; category toggles
 * are layer filters and visibility, so turning a loaded category on or off doesn't touch the data.
 */
export function addMachineLayer(map: MapLibreMap, opts: MachineLayerOptions): MachineLayer {
  const toLngLat = opts.toLngLat ?? mercatorUnitToLngLat;
  const loaded = new Set<MachineCategory>();
  let points: BuildablePoint[] = [];
  let visible: MachineCategory[] = [...(opts.categories ?? DEFAULT_MACHINE_CATEGORIES)];
  const stats: MachineLayerStats = { points: 0, queryMs: 0, buildMs: 0 };
  let popup: Popup | null = null;
  let removed = false;
  const keyIndex = new Map<string, number>();
  let emphasis: MachineEmphasis | null = null;
  let unassigned: ReadonlySet<string> | null = null;
  let popupExtras: PopupExtras | null = null;
  let extractorInfo: ExtractorInfo | null = null;
  let shiftClick: ((key: string) => void) | null = null;
  let interactive = true;
  // Toggles run one at a time, in order, so a slow load can't land after a later toggle.
  let queue: Promise<unknown>;

  const z0 = () => opts.baseZoom ?? map.getMinZoom();

  function addLayers() {
    const base = z0();
    map.addSource(MACHINE_SOURCE_ID, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    for (const c of MACHINE_CATEGORIES) {
      const color = MACHINE_CATEGORY_COLORS[c];
      map.addLayer(
        {
          id: machineHeatLayerId(c),
          type: 'heatmap',
          source: MACHINE_SOURCE_ID,
          maxzoom: base + 1.5,
          filter: ['==', ['get', 'category'], c],
          layout: { visibility: 'none' },
          paint: {
            'heatmap-weight': 1,
            'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], base, 0.6, base + 1.5, 1.4],
            'heatmap-radius': ['interpolate', ['linear'], ['zoom'], base, 6, base + 1.5, 14],
            'heatmap-color': [
              'interpolate',
              ['linear'],
              ['heatmap-density'],
              0,
              rgba(color, 0),
              0.15,
              rgba(color, 0.35),
              0.5,
              rgba(color, 0.7),
              1,
              rgba(color, 0.95),
            ],
            'heatmap-opacity': ['interpolate', ['linear'], ['zoom'], base + 0.75, 0.9, base + 1.25, 0],
          },
        },
        opts.beforeId,
      );
    }
    const colorMatch: unknown[] = ['match', ['get', 'category']];
    for (const c of MACHINE_CATEGORIES) colorMatch.push(c, MACHINE_CATEGORY_COLORS[c]);
    colorMatch.push('#E7E9ED');
    map.addLayer(
      {
        id: MACHINE_CIRCLE_LAYER_ID,
        type: 'circle',
        source: MACHINE_SOURCE_ID,
        minzoom: base + 0.75,
        filter: categoryFilter(),
        paint: {
          'circle-color': colorMatch as never,
          // Same sizes as before up to 4×; past it the dots barely grow, so zooming toward 10× opens
          // gaps between neighbouring machines instead of keeping them merged.
          'circle-radius': ['interpolate', ['linear'], ['zoom'], base + 1, 2, base + 2, 3.25, base + 4, 4.5],
          ...circleEmphasisPaint(base, false),
        },
      },
      opts.beforeId,
    );
    map.addSource(UNASSIGNED_SOURCE_ID, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer(
      {
        id: UNASSIGNED_LAYER_ID,
        type: 'circle',
        source: UNASSIGNED_SOURCE_ID,
        paint: {
          'circle-color': '#FF5DA2',
          'circle-opacity': ['interpolate', ['linear'], ['zoom'], base, 0.55, base + 1, 0],
          'circle-radius': ['interpolate', ['linear'], ['zoom'], base, 1.6, base + 1, 3.5, base + 2, 5.25, base + 4, 7],
          'circle-stroke-color': '#FF5DA2',
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], base, 0, base + 1, 1.4, base + 3, 1.8],
          'circle-stroke-opacity': 0.95,
        },
      },
      opts.beforeId,
    );
  }

  /** Circle opacity and stroke, with the emphasis factors when `active`. */
  function circleEmphasisPaint(base: number, active: boolean) {
    const isMember = ['boolean', ['feature-state', 'member'], false];
    const isOff = ['boolean', ['feature-state', 'off'], false];
    const isB = ['boolean', ['feature-state', 'b'], false];
    const factor = active
      ? ['case', isOff, EMPHASIS.offFloor, isMember, EMPHASIS.member, EMPHASIS.other]
      : 1;
    const op = (v: number) => (active ? ['*', v, factor] : v);
    return {
      'circle-opacity': ['interpolate', ['linear'], ['zoom'], base + 0.75, 0, base + 1.25, op(0.92)] as never,
      'circle-stroke-color': (active ? ['case', isB, '#5BA8F5', ['all', isMember, ['!', isOff]], '#FFFFFF', '#0B0C0F'] : '#0B0C0F') as never,
      'circle-stroke-width': (active
        ? ['interpolate', ['linear'], ['zoom'], base + 1, ['case', ['all', isMember, ['!', isOff]], 0.6, 0], base + 3, ['case', ['all', isMember, ['!', isOff]], 1.4, 0.75]]
        : ['interpolate', ['linear'], ['zoom'], base + 1, 0, base + 3, 0.75]) as never,
      'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], base + 0.75, 0, base + 1.25, op(0.8)] as never,
    };
  }

  function applyEmphasis() {
    if (removed || !map.getLayer(MACHINE_CIRCLE_LAYER_ID)) return;
    map.removeFeatureState({ source: MACHINE_SOURCE_ID });
    const paint = circleEmphasisPaint(z0(), !!emphasis);
    for (const [k, v] of Object.entries(paint)) map.setPaintProperty(MACHINE_CIRCLE_LAYER_ID, k as never, v);
    if (!emphasis) return;
    for (const key of emphasis.members) {
      const id = keyIndex.get(key);
      if (id === undefined) continue;
      const state: Record<string, boolean> = { member: true };
      if (emphasis.offFloor.has(key)) state.off = true;
      if (emphasis.partB?.has(key)) state.b = true;
      map.setFeatureState({ source: MACHINE_SOURCE_ID, id }, state);
    }
  }

  function applyUnassigned() {
    if (removed) return;
    const src = map.getSource(UNASSIGNED_SOURCE_ID) as GeoJSONSource | undefined;
    if (!src) return;
    const features: { type: 'Feature'; geometry: { type: 'Point'; coordinates: [number, number] }; properties: { i: number } }[] = [];
    if (unassigned) {
      for (const key of unassigned) {
        const i = keyIndex.get(key);
        const p = i === undefined ? undefined : points[i];
        if (!p || !visible.includes(p.category as MachineCategory)) continue;
        features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: machineLngLat(p, opts.calibration, toLngLat) }, properties: { i: i! } });
      }
    }
    src.setData({ type: 'FeatureCollection', features } as never);
  }

  function categoryFilter() {
    return ['in', ['get', 'category'], ['literal', visible]] as never;
  }

  function applyVisibility() {
    for (const c of MACHINE_CATEGORIES) {
      map.setLayoutProperty(machineHeatLayerId(c), 'visibility', visible.includes(c) ? 'visible' : 'none');
    }
    map.setFilter(MACHINE_CIRCLE_LAYER_ID, categoryFilter());
  }

  async function ensureLoaded(wanted: readonly MachineCategory[]) {
    const missing = wanted.filter((c) => !loaded.has(c));
    if (missing.length === 0) return;
    const t0 = performance.now();
    const more = await opts.fetchPoints(missing);
    stats.queryMs += performance.now() - t0;
    if (removed) return;
    for (const c of missing) loaded.add(c);
    const start = points.length;
    points = points.concat(more);
    for (let i = start; i < points.length; i++) keyIndex.set(points[i].key, i);
    const t1 = performance.now();
    const data = buildMachinesGeoJSON(points, opts.calibration, toLngLat);
    (map.getSource(MACHINE_SOURCE_ID) as GeoJSONSource).setData(data as never);
    stats.buildMs = performance.now() - t1;
    stats.points = points.length;
  }

  function setCategories(cats: readonly MachineCategory[]): Promise<MachineLayerStats> {
    const next = queue.then(async () => {
      if (removed) return { ...stats };
      await ensureLoaded(cats);
      if (removed) return { ...stats };
      visible = [...cats];
      applyVisibility();
      applyEmphasis();
      applyUnassigned();
      return { ...stats };
    });
    queue = next.catch(() => undefined);
    return next;
  }

  function openPopup(p: BuildablePoint) {
    popup?.remove();
    const body = machinePopupElement(machinePopupModel(p, extractorInfo?.(p) ?? null));
    const thisPopup = new Popup({ className: 'machine-popup', maxWidth: '300px', closeButton: true, focusAfterOpen: false });
    const extra = popupExtras?.(p, () => thisPopup.remove());
    if (extra) body.append(extra);
    popup = thisPopup
      // Same transform as the dots, so the popup's tip sits on the dot.
      .setLngLat(machineLngLat(p, opts.calibration, toLngLat))
      .setDOMContent(body)
      .addTo(map);
  }

  const onClick = (e: MapLayerMouseEvent) => {
    if (!interactive) return;
    const f = e.features?.[0];
    const i = Number(f?.properties?.i);
    const p = Number.isInteger(i) ? points[i] : undefined;
    if (!p) return;
    if (shiftClick && e.originalEvent?.shiftKey) {
      popup?.remove();
      popup = null;
      shiftClick(p.key);
      return;
    }
    openPopup(p);
  };
  const onEnter = () => {
    if (interactive) map.getCanvas().style.cursor = 'pointer';
  };
  const onLeave = () => {
    if (interactive) map.getCanvas().style.cursor = '';
  };

  // Layers first; every setCategories (the initial one included) queues behind this.
  queue = whenStyleLoaded(map).then(() => {
    if (removed) return;
    addLayers();
    map.on('click', MACHINE_CIRCLE_LAYER_ID, onClick);
    map.on('mouseenter', MACHINE_CIRCLE_LAYER_ID, onEnter);
    map.on('mouseleave', MACHINE_CIRCLE_LAYER_ID, onLeave);
  });
  const ready = setCategories(visible);

  return {
    ready,
    setCategories,
    categories: () => [...visible],
    stats: () => ({ ...stats }),
    openPopup,
    setEmphasis(e) {
      emphasis = e;
      void queue.then(applyEmphasis);
    },
    setUnassigned(keys) {
      unassigned = keys;
      void queue.then(applyUnassigned);
    },
    setPopupExtras(fn) {
      popupExtras = fn;
    },
    setExtractorInfo(fn) {
      extractorInfo = fn;
    },
    setShiftClick(fn) {
      shiftClick = fn;
    },
    setInteractive(on) {
      interactive = on;
      if (!on) {
        popup?.remove();
        popup = null;
      }
    },
    remove() {
      if (removed) return;
      removed = true;
      popup?.remove();
      popup = null;
      map.off('click', MACHINE_CIRCLE_LAYER_ID, onClick);
      map.off('mouseenter', MACHINE_CIRCLE_LAYER_ID, onEnter);
      map.off('mouseleave', MACHINE_CIRCLE_LAYER_ID, onLeave);
      if (!map.getStyle()) return;
      if (map.getLayer(UNASSIGNED_LAYER_ID)) map.removeLayer(UNASSIGNED_LAYER_ID);
      if (map.getSource(UNASSIGNED_SOURCE_ID)) map.removeSource(UNASSIGNED_SOURCE_ID);
      if (map.getLayer(MACHINE_CIRCLE_LAYER_ID)) map.removeLayer(MACHINE_CIRCLE_LAYER_ID);
      for (const c of MACHINE_CATEGORIES) if (map.getLayer(machineHeatLayerId(c))) map.removeLayer(machineHeatLayerId(c));
      if (map.getSource(MACHINE_SOURCE_ID)) map.removeSource(MACHINE_SOURCE_ID);
    },
  };
}

/** The popup's DOM: display name, recipe, resource and purity (extractors), clock, boost, height, and the instance key with a copy button. */
export function machinePopupElement(m: ReturnType<typeof machinePopupModel>): HTMLElement {
  const root = document.createElement('div');
  root.className = 'machine-popup-body';
  root.dataset.testid = 'machine-popup';

  const title = document.createElement('div');
  title.className = 'machine-popup-title';
  title.textContent = m.title;
  const cat = document.createElement('div');
  cat.className = 'machine-popup-category';
  cat.textContent = m.categoryLabel;
  root.append(title, cat);

  const dl = document.createElement('dl');
  const row = (k: string, v: string | null) => {
    if (v === null) return;
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    dl.append(dt, dd);
  };
  row('Recipe', m.recipe);
  row('Resource', m.resource);
  row('Purity', m.purity);
  row('Clock', m.clock);
  row('Boost', m.boost);
  row('Height', m.height);
  root.append(dl);

  const keyRow = document.createElement('div');
  keyRow.className = 'machine-popup-key';
  const code = document.createElement('code');
  code.textContent = m.key;
  code.title = m.key;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = 'Copy';
  copy.setAttribute('aria-label', 'Copy instance key');
  copy.addEventListener('click', () => {
    const done = (label: string) => {
      copy.textContent = label;
      window.setTimeout(() => (copy.textContent = 'Copy'), 1500);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(m.key).then(
        () => done('Copied'),
        () => selectText(code, done),
      );
    } else {
      selectText(code, done);
    }
  });
  keyRow.append(code, copy);
  root.append(keyRow);
  return root;
}

/** Clipboard API unavailable or refused: select the key so Cmd/Ctrl+C works. */
function selectText(el: HTMLElement, done: (label: string) => void) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
  done('Selected');
}
