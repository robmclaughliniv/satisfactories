import { describe, expect, it } from 'vitest';
import { WORLD_NODES, createWorldNodeLookup, shortInstanceName } from './worldNodes';

describe('world nodes', () => {
  it('has the 1.0 map: 459 nodes, 118 well satellites, 17 cores, 31 geysers', () => {
    const count = (k: string) => WORLD_NODES.filter((n) => n.kind === k).length;
    expect([count('node'), count('well'), count('core'), count('geyser')]).toEqual([459, 118, 17, 31]);
  });

  it('matches the wiki totals for iron ore', () => {
    const iron = WORLD_NODES.filter((n) => n.resource === 'Desc_OreIron_C');
    expect(['impure', 'normal', 'pure'].map((p) => iron.filter((n) => n.purity === p).length)).toEqual([39, 42, 46]);
  });

  it('gives cores no purity and everything else one', () => {
    for (const n of WORLD_NODES) expect(n.purity === null).toBe(n.kind === 'core');
  });

  it('resolves by name, then by position within 5 m of the same kind', () => {
    const look = createWorldNodeLookup();
    expect(look.resolve('Persistent_Level:PersistentLevel.BP_ResourceNode11', 'node')?.resource).toBe('Desc_Stone_C');
    // 1.2 renamed this node; it sits 1.3 m from BP_ResourceNode11.
    const renamed = 'Persistent_Level:PersistentLevel.BP_ResourceNode20_UAID_04D9F5D42711A7C902_1245462149';
    expect(look.resolve(renamed, 'node')).toBeNull();
    expect(look.resolve(renamed, 'node', { x: -278906, y: -186363 })?.id).toBe('BP_ResourceNode11');
    expect(look.resolve(renamed, 'well', { x: -278906, y: -186363 })).toBeNull();
    expect(look.resolve('BP_Nope', 'node', { x: -278906 + 600, y: -186363 })).toBeNull();
  });

  it('shortens instance names', () => {
    expect(shortInstanceName('Persistent_Level:PersistentLevel.BP_FrackingSatellite13')).toBe('BP_FrackingSatellite13');
    expect(shortInstanceName('BP_FrackingSatellite13')).toBe('BP_FrackingSatellite13');
  });
});
