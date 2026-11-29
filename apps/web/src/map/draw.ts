// Phase 2.2 Track 1a: drawing and editing one factory shape on the MapLibre map, with Terra Draw.
//
// One shape at a time. `draw()` starts the polygon tool (click to add corners; Enter or a
// double-click finishes); `edit()` loads an outline and selects it, so corners drag, a midpoint
// drag adds a corner and a right-click deletes one (never below 3). The ring is reported in lngLat
// as it changes, and the app turns it into world cm (`shapes.ts`) and decides what to save. Nothing
// here writes anything: one command per finished draw or saved edit is the caller's job.
//
// Esc is the caller's too (it also cancels the toolbar state); Terra Draw's own cancel key is off.
import type { Map as MapLibreMap, MapMouseEvent } from 'maplibre-gl';
import {
  TerraDraw,
  TerraDrawPolygonMode,
  TerraDrawSelectMode,
  type GeoJSONStoreFeatures,
  type HexColor,
} from 'terra-draw';
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter';
import type { LngLatTuple } from './geojson';

export type ShapeDrawerEvents = {
  /** The ring being drawn or edited changed (closed ring, lngLat), or null when there is none. */
  onChange: (ring: LngLatTuple[] | null) => void;
  /** The polygon tool closed a shape (Enter, double-click, or a click on the first corner). */
  onFinish: (ring: LngLatTuple[]) => void;
};

export type ShapeDrawer = {
  /** Start drawing a new outline. */
  draw(color: string): void;
  /** Load an outline (closed lngLat ring) and select it for editing. */
  edit(ring: LngLatTuple[], color: string): void;
  /** The current ring (closed), or null. While drawing it includes the corner under the pointer. */
  current(): LngLatTuple[] | null;
  /** Corners placed so far while drawing (the pointer's corner excluded). */
  placedCorners(): number;
  /** Finish the outline being drawn, as Enter does. */
  finish(): void;
  /** Leave drawing or editing and clear the outline. */
  stop(): void;
  /** Which tool is on. */
  mode(): 'idle' | 'draw' | 'edit';
  destroy(): void;
};

// Terra Draw refuses to load a self-crossing polygon (`addFeatures` validates with its polygon
// mode). A bow-tie has to load so the user can fix it, with our own error shown (shapes.ts).
class ShapePolygonMode extends TerraDrawPolygonMode {
  override validateFeature(feature: unknown) {
    const r = super.validateFeature(feature);
    return !r.valid && /intersects itself/i.test(r.reason ?? '') ? { valid: true } : r;
  }
}

/** Terra Draw rejects coordinates with more than 9 decimals. */
const round9 = (v: number) => Math.round(v * 1e9) / 1e9;

const hex = (c: string): HexColor => (/^#[0-9a-f]{6}$/i.test(c) ? (c as HexColor) : '#F5882E');

export function createShapeDrawer(map: MapLibreMap, events: ShapeDrawerEvents): ShapeDrawer {
  let color: HexColor = '#F5882E';
  let mode: 'idle' | 'draw' | 'edit' = 'idle';
  let editId: string | number | null = null;
  const colorFn = () => color;

  const td = new TerraDraw({
    adapter: new TerraDrawMapLibreGLAdapter({ map, prefixId: 'shape-draw' }),
    modes: [
      new ShapePolygonMode({
        keyEvents: { cancel: null, finish: 'Enter' },
        pointerDistance: 30,
        styles: {
          fillColor: colorFn,
          fillOpacity: 0.18,
          outlineColor: colorFn,
          outlineWidth: 2,
          closingPointColor: '#FFFFFF',
          closingPointWidth: 5,
          closingPointOutlineColor: colorFn,
          closingPointOutlineWidth: 2,
        },
      }),
      new TerraDrawSelectMode({
        allowManualDeselection: false,
        keyEvents: null,
        flags: {
          polygon: {
            feature: {
              draggable: false,
              // Our own check (shapes.ts) explains the problem and keeps Save off; Terra Draw's
              // would silently refuse the drag instead.
              selfIntersectable: true,
              coordinates: { midpoints: true, draggable: true, deletable: true },
            },
          },
        },
        styles: {
          selectedPolygonColor: colorFn,
          selectedPolygonFillOpacity: 0.18,
          selectedPolygonOutlineColor: colorFn,
          selectedPolygonOutlineWidth: 2.5,
          selectionPointColor: '#FFFFFF',
          selectionPointOutlineColor: colorFn,
          selectionPointWidth: 5,
          selectionPointOutlineWidth: 2,
          midPointColor: colorFn,
          midPointOutlineColor: '#FFFFFF',
          midPointWidth: 3.5,
          midPointOutlineWidth: 1,
        },
      }),
    ],
  });

  function polygons(): GeoJSONStoreFeatures[] {
    return td.getSnapshot().filter((f) => f.geometry.type === 'Polygon');
  }

  function current(): LngLatTuple[] | null {
    const f = editId !== null ? td.getSnapshotFeature(editId) : polygons()[0];
    if (!f || f.geometry.type !== 'Polygon') return null;
    return (f.geometry.coordinates[0] as number[][]).map(([lng, lat]) => [lng, lat] as LngLatTuple);
  }

  // Terra Draw reports every vertex and midpoint marker it restyles, many times over, with the
  // outline itself unchanged. Pass on real changes only, or the live count's debounce never settles.
  let lastRing = '';
  const emitChange = (force = false) => {
    const ring = current();
    const key = ring ? ring.map((p) => `${p[0]},${p[1]}`).join(';') : '';
    if (!force && key === lastRing) return;
    lastRing = key;
    events.onChange(ring);
  };
  td.on('change', () => {
    if (mode !== 'idle') emitChange();
  });
  td.on('finish', (id, ctx) => {
    if (mode !== 'draw' || ctx.mode !== 'polygon') return;
    const f = td.getSnapshotFeature(id);
    if (!f || f.geometry.type !== 'Polygon') return;
    const ring = (f.geometry.coordinates[0] as number[][]).map(([lng, lat]) => [lng, lat] as LngLatTuple);
    events.onFinish(ring);
  });

  function finish() {
    if (mode !== 'draw') return;
    map.getCanvas().dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
  }

  // A double-click finishes (MapLibre's double-click zoom is off on this map).
  const onDblClick = (e: MapMouseEvent) => {
    if (mode !== 'draw') return;
    e.preventDefault();
    finish();
  };
  map.on('dblclick', onDblClick);

  let started = false;
  const ensureStarted = () => {
    if (started) return;
    td.start();
    started = true;
  };

  function reset() {
    if (!started) return;
    td.setMode('static');
    td.clear();
    editId = null;
  }

  return {
    draw(c) {
      ensureStarted();
      reset();
      color = hex(c);
      mode = 'draw';
      td.setMode('polygon');
      emitChange(true);
    },
    edit(ring, c) {
      ensureStarted();
      reset();
      color = hex(c);
      mode = 'edit';
      const closed = ring.length > 0 && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) ? [...ring, ring[0]] : ring;
      const [res] = td.addFeatures([
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [closed.map((p) => [round9(p[0]), round9(p[1])])] }, properties: { mode: 'polygon' } },
      ]);
      if (!res?.valid) {
        mode = 'idle';
        throw new Error(res?.reason ?? 'The outline could not be loaded for editing.');
      }
      editId = res.id as string | number;
      td.setMode('select');
      td.selectFeature(editId);
      emitChange(true);
    },
    current,
    placedCorners() {
      const ring = current();
      // The drawing ring is closed and its last real point follows the pointer.
      return ring ? Math.max(0, ring.length - 2) : 0;
    },
    finish,
    stop() {
      mode = 'idle';
      reset();
    },
    mode: () => mode,
    destroy() {
      mode = 'idle';
      map.off('dblclick', onDblClick);
      if (started) {
        try {
          td.stop();
        } catch {
          // The map may already be gone.
        }
      }
      started = false;
    },
  };
}
