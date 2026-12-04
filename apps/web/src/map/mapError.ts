// Why the map could not start, worked out from the error MapCanvas threw. No MapLibre import, so
// MapScreen can use it without pulling MapLibre into the startup bundle.

/** `webgl`: the browser gave no WebGL2 context. `load`: the map's code chunk failed to download. */
export type MapErrorKind = 'webgl' | 'load' | 'other';

export function mapErrorKind(err: unknown): MapErrorKind {
  const name = err instanceof Error ? err.name : '';
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  // MapLibre 6 throws GPUInitializationError from the Map constructor when getContext('webgl2')
  // returns null (no WebGL2, hardware acceleration off, GPU blocklisted, too many contexts).
  if (name === 'GPUInitializationError' || /webgl/i.test(message)) return 'webgl';
  // A lazy chunk that fails to fetch (offline before it was cached, or a stale deploy).
  if (/dynamically imported module|importing a module script failed|failed to fetch/i.test(message)) return 'load';
  return 'other';
}
