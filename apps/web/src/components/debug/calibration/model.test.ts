import { describe, expect, it } from 'vitest';
import { hasReadableName, worldLabel } from './model';

describe('worldLabel', () => {
  it('shows the session name', () => {
    expect(worldLabel('Huq--U6', { 'Huq--U6': 'L33 Andarr' })).toBe('L33 Andarr');
  });
  it('falls back to the id when the name is unknown', () => {
    expect(worldLabel('Huq--U6', {})).toBe('Huq--U6');
  });
  it('adds the start of the id when two worlds share a name', () => {
    const names = { abcdef123: 'Base', xyz789000: 'Base' };
    expect(worldLabel('abcdef123', names)).toBe('Base · abcdef');
    expect(worldLabel('xyz789000', names)).toBe('Base · xyz789');
  });
});

describe('hasReadableName', () => {
  it('reads names only from current-layout worlds', () => {
    expect(hasReadableName('/worlds/abc/manifest.sqlite3')).toBe(true);
    expect(hasReadableName('/worlds/abc.sqlite3')).toBe(false);
  });
});
