import { describe, expect, it } from 'vitest';
import { mapErrorKind } from './mapError';

class GPUInitializationError extends Error {
  constructor() {
    super('WebGL2 is required to display this map.');
    this.name = 'GPUInitializationError';
  }
}

describe('mapErrorKind', () => {
  it("reads MapLibre's GPUInitializationError as a WebGL problem", () => {
    expect(mapErrorKind(new GPUInitializationError())).toBe('webgl');
  });

  it('reads other WebGL failures by their message', () => {
    expect(mapErrorKind(new Error('Failed to initialize WebGL'))).toBe('webgl');
  });

  it('reads a failed lazy chunk as a load problem', () => {
    expect(mapErrorKind(new TypeError('Failed to fetch dynamically imported module: /assets/MapCanvas-abc.js'))).toBe('load');
    expect(mapErrorKind(new TypeError('Importing a module script failed.'))).toBe('load');
  });

  it('leaves anything else as other', () => {
    expect(mapErrorKind(new Error('boom'))).toBe('other');
    expect(mapErrorKind(undefined)).toBe('other');
  });
});
