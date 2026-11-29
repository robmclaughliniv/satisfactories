import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Map as MapLibreMap, setWorkerUrl, type LngLatBoundsLike } from 'maplibre-gl';
// MapLibre 6 finds its worker next to its own module by default, which a bundle breaks. Ship the
// worker as a local asset instead (offline-safe, no CDN). The map shell needs the same line.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { imageCornersMercatorUnit, type Calibration } from '@satisfactories/geo';
import { MAP_CALIBRATION } from '../../map/calibration';
import type { SnapshotStore } from '@satisfactories/snapshot-store';
import {
  DEFAULT_MACHINE_CATEGORIES,
  MACHINE_CATEGORY_OPTIONS,
  addMachineLayer,
  machineLngLat,
  mercatorUnitToLngLat,
  type MachineCategory,
  type MachineLayer,
  type MachineLayerStats,
} from '../../map/layers/machines';

// Phase 2.1 Track 1c: a bare MapLibre map with only the base image and the machine layer, opened
// from the snapshot debug panel. It exists to develop and time the layer before Track 2 plugs it
// into the real map screen; it is not the map shell.

const MAP_IMAGE_URL = '/assets/map.jpg';

setWorkerUrl(maplibreWorkerUrl);

type Timing = MachineLayerStats & { firstRenderMs: number | null };

export default function MachineLayerPreview({
  store,
  snapshotId,
  onClose,
  calibration = MAP_CALIBRATION,
}: {
  store: SnapshotStore;
  snapshotId: string;
  onClose: () => void;
  calibration?: Calibration;
}) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const layerRef = useRef<MachineLayer | null>(null);
  const [cats, setCats] = useState<MachineCategory[]>([...DEFAULT_MACHINE_CATEGORIES]);
  const [timing, setTiming] = useState<Timing | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const corners = imageCornersMercatorUnit(calibration).map(mercatorUnitToLngLat) as [
      [number, number],
      [number, number],
      [number, number],
      [number, number],
    ];
    const bounds: LngLatBoundsLike = [corners[3], corners[1]]; // south-west, north-east
    const t0 = performance.now();
    const map = new MapLibreMap({
      container: el,
      // Offline-safe: no remote style, tiles or glyphs.
      style: {
        version: 8,
        sources: {
          'base-map': { type: 'image', url: MAP_IMAGE_URL, coordinates: corners },
        },
        layers: [
          { id: 'background', type: 'background', paint: { 'background-color': '#0B0C0F' } },
          {
            id: 'base-map',
            type: 'raster',
            source: 'base-map',
            paint: { 'raster-saturation': -0.22, 'raster-brightness-max': 0.62, 'raster-fade-duration': 0 },
          },
        ],
      },
      bounds,
      maxBounds: bounds,
      renderWorldCopies: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      attributionControl: false,
    });
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    mapRef.current = map;
    map.once('load', () => {
      // The whole image fits at the initial zoom: that's 1×. Allow up to 16× for the preview.
      const base = map.getZoom();
      map.setMinZoom(base);
      map.setMaxZoom(base + 4);
      const layer = addMachineLayer(map, {
        calibration,
        baseZoom: base,
        categories: DEFAULT_MACHINE_CATEGORIES,
        fetchPoints: (c) => store.buildablePoints(snapshotId, c),
      });
      layerRef.current = layer;
      layer.ready.then(
        (s) => {
          setTiming({ ...s, firstRenderMs: null });
          map.once('idle', () => setTiming({ ...layer.stats(), firstRenderMs: performance.now() - t0 }));
        },
        (err: unknown) => setError(String((err as Error)?.message ?? err)),
      );
    });
    return () => {
      layerRef.current?.remove();
      layerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, [store, snapshotId, calibration]);

  const toggle = (c: MachineCategory) => {
    const next = cats.includes(c) ? cats.filter((x) => x !== c) : [...cats, c];
    setCats(next);
    layerRef.current?.setCategories(next).then(
      (s) => setTiming((t) => ({ ...s, firstRenderMs: t?.firstRenderMs ?? null })),
      (err: unknown) => setError(String((err as Error)?.message ?? err)),
    );
  };

  // Centre a production machine at 4× so a click on the map's centre hits it (also the e2e hook).
  const zoomToMachine = async () => {
    const map = mapRef.current;
    if (!map) return;
    const [p] = await store.buildablePoints(snapshotId, ['production']);
    if (!p) return;
    map.jumpTo({ center: machineLngLat(p, calibration, mercatorUnitToLngLat), zoom: map.getMinZoom() + 2 });
  };

  return (
    <div style={overlay} data-testid="machine-preview">
      <div style={toolbar}>
        <strong style={{ fontFamily: "'Space Grotesk',sans-serif" }}>Machine layer preview</strong>
        {MACHINE_CATEGORY_OPTIONS.map((o) => (
          <label key={o.category} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={cats.includes(o.category)}
              onChange={() => toggle(o.category)}
              data-testid={`machine-toggle-${o.category}`}
            />
            <span style={{ width: 8, height: 8, borderRadius: 4, background: o.color, display: 'inline-block' }} />
            {o.label}
          </label>
        ))}
        <button type="button" style={btn} onClick={() => void zoomToMachine()} data-testid="machine-zoom-to">
          Zoom to a machine
        </button>
        <span style={{ color: '#9AA0AA' }} data-testid="machine-stats" data-points={timing?.points ?? ''}>
          {timing
            ? `${timing.points.toLocaleString('en-US')} points · query ${timing.queryMs.toFixed(0)} ms · build ${timing.buildMs.toFixed(0)} ms` +
              (timing.firstRenderMs === null ? '' : ` · map open → first render ${timing.firstRenderMs.toFixed(0)} ms`)
            : 'Loading…'}
        </span>
        {error && <span style={{ color: '#FCA5A5' }}>{error}</span>}
        <button type="button" style={{ ...btn, marginLeft: 'auto' }} onClick={onClose} aria-label="Close preview">
          Close
        </button>
      </div>
      <div ref={container} style={{ flex: 1, minHeight: 0 }} data-testid="machine-preview-map" />
    </div>
  );
}

const overlay: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 1000,
  display: 'flex',
  flexDirection: 'column',
  background: '#0B0C0F',
  color: '#E7E9ED',
  font: "12px/1.4 'Inter',system-ui,sans-serif",
};

const toolbar: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 12,
  alignItems: 'center',
  padding: '8px 12px',
  borderBottom: '1px solid #2A2F39',
  background: '#161A21',
};

const btn: CSSProperties = {
  background: '#1C2027',
  color: '#E7E9ED',
  border: '1px solid #2E343F',
  borderRadius: 6,
  padding: '4px 10px',
  font: 'inherit',
  cursor: 'pointer',
};
