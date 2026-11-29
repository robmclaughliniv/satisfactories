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

export * from './machinesData';

export const MACHINE_SOURCE_ID = 'machines';
export const MACHINE_CIRCLE_LAYER_ID = 'machines-circle';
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

export type MachineLayer = {
  /** Resolves once the initial categories are on the map. */
  ready: Promise<MachineLayerStats>;
  /** Show exactly these categories, loading any that were never fetched. */
  setCategories(categories: readonly MachineCategory[]): Promise<MachineLayerStats>;
  categories(): MachineCategory[];
  stats(): MachineLayerStats;
  /** Opens the popup for a point (also what a click does). */
  openPopup(point: BuildablePoint): void;
  remove(): void;
};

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
          'circle-radius': ['interpolate', ['linear'], ['zoom'], base + 1, 2, base + 3, 4.5, base + 5, 8],
          'circle-opacity': ['interpolate', ['linear'], ['zoom'], base + 0.75, 0, base + 1.25, 0.92],
          'circle-stroke-color': '#0B0C0F',
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], base + 1, 0, base + 3, 0.75],
          'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], base + 0.75, 0, base + 1.25, 0.8],
        },
      },
      opts.beforeId,
    );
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
    points = points.concat(more);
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
      return { ...stats };
    });
    queue = next.catch(() => undefined);
    return next;
  }

  function openPopup(p: BuildablePoint) {
    popup?.remove();
    popup = new Popup({ className: 'machine-popup', maxWidth: '300px', closeButton: true, focusAfterOpen: false })
      // Same transform as the dots, so the popup's tip sits on the dot.
      .setLngLat(machineLngLat(p, opts.calibration, toLngLat))
      .setDOMContent(machinePopupElement(machinePopupModel(p)))
      .addTo(map);
  }

  const onClick = (e: MapLayerMouseEvent) => {
    const f = e.features?.[0];
    const i = Number(f?.properties?.i);
    const p = Number.isInteger(i) ? points[i] : undefined;
    if (p) openPopup(p);
  };
  const onEnter = () => (map.getCanvas().style.cursor = 'pointer');
  const onLeave = () => (map.getCanvas().style.cursor = '');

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
    remove() {
      if (removed) return;
      removed = true;
      popup?.remove();
      popup = null;
      map.off('click', MACHINE_CIRCLE_LAYER_ID, onClick);
      map.off('mouseenter', MACHINE_CIRCLE_LAYER_ID, onEnter);
      map.off('mouseleave', MACHINE_CIRCLE_LAYER_ID, onLeave);
      if (!map.getStyle()) return;
      if (map.getLayer(MACHINE_CIRCLE_LAYER_ID)) map.removeLayer(MACHINE_CIRCLE_LAYER_ID);
      for (const c of MACHINE_CATEGORIES) if (map.getLayer(machineHeatLayerId(c))) map.removeLayer(machineHeatLayerId(c));
      if (map.getSource(MACHINE_SOURCE_ID)) map.removeSource(MACHINE_SOURCE_ID);
    },
  };
}

/** The popup's DOM: display name, recipe, clock, boost, height, and the instance key with a copy button. */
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
