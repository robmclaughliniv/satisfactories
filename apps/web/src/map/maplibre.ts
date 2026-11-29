// The only module that imports MapLibre. It is reached through the lazy `MapCanvas` chunk, so
// MapLibre (JS, CSS and worker) stays out of the startup bundle.
import { MercatorCoordinate, setWorkerUrl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre 6 finds its worker next to its own module by default; once bundled that file is gone,
// so ship it as an asset and point MapLibre at it. Same origin, precached for offline.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type { MercatorUnitPoint } from '@satisfactories/geo';
import type { LngLatTuple } from './geojson';

setWorkerUrl(workerUrl);

/** `@satisfactories/geo` mercator unit → MapLibre lng/lat (the non-geographic projection trick). */
export function toLngLat(m: MercatorUnitPoint): LngLatTuple {
  const ll = new MercatorCoordinate(m.u, m.v).toLngLat();
  return [ll.lng, ll.lat];
}

/** MapLibre lng/lat → mercator unit. */
export function fromLngLat(lngLat: { lng: number; lat: number }): MercatorUnitPoint {
  const m = MercatorCoordinate.fromLngLat(lngLat);
  return { u: m.x, v: m.y };
}
