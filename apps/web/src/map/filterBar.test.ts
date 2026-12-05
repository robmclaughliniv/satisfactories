import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LAYER_VISIBILITY,
  buildingFilterLabel,
  factoryFilterActive,
  factoryFilterLabel,
  getRememberedLayers,
  getRememberedLineLinks,
  getRememberedNetworks,
  LINE_LINK_OPTIONS,
  rememberLineLinks,
  networkFilterLabel,
  rememberNetworks,
  rememberLayers,
} from './filterBar';

describe('map filter bar labels', () => {
  it('names the picked status and tag, or All', () => {
    expect(factoryFilterLabel({ key: 'all', label: 'All' }, 'all')).toBe('All');
    expect(factoryFilterLabel({ key: 'planned', label: 'Planned' }, 'all')).toBe('Planned');
    expect(factoryFilterLabel({ key: 'all', label: 'All' }, 'iron')).toBe('iron');
    expect(factoryFilterLabel({ key: 'operational', label: 'Operational' }, 'iron')).toBe('Operational · iron');
  });

  it('counts the building categories that are on', () => {
    expect(buildingFilterLabel(7, 7)).toBe('All');
    expect(buildingFilterLabel(4, 7)).toBe('4 of 7');
    expect(buildingFilterLabel(0, 7)).toBe('None');
  });

  it('marks the factory filter active only when narrowed', () => {
    expect(factoryFilterActive('all', 'all')).toBe(false);
    expect(factoryFilterActive('planned', 'all')).toBe(true);
    expect(factoryFilterActive('all', 'iron')).toBe(true);
  });
});

describe('layer visibility', () => {
  it('starts with icons and boundaries on and remembers changes for the session', () => {
    expect(getRememberedLayers()).toEqual(DEFAULT_LAYER_VISIBILITY);
    rememberLayers({ icons: false, boundaries: true });
    expect(getRememberedLayers()).toEqual({ icons: false, boundaries: true });
    rememberLayers(DEFAULT_LAYER_VISIBILITY);
  });
});

describe('Networks dropdown', () => {
  const labels = { rail: 'Rail', hypertube: 'Hypertubes', truck: 'Truck routes', drone: 'Drones', belt: 'Belts', pipe: 'Pipes', power: 'Power' } as const;
  it('starts with every network off and remembers the switches for the session', () => {
    expect(getRememberedNetworks()).toEqual([]);
    rememberNetworks(['rail', 'drone']);
    expect(getRememberedNetworks()).toEqual(['rail', 'drone']);
    rememberNetworks([]);
  });
  it('labels the button', () => {
    expect(networkFilterLabel([], labels)).toBe('Off');
    expect(networkFilterLabel(['hypertube'], labels)).toBe('Hypertubes');
    expect(networkFilterLabel(['rail', 'truck'], labels)).toBe('2 on');
  });
});

describe('line-link switches', () => {
  it('offers belt links and pipe links, both on at first, and remembers them for the session', () => {
    expect(LINE_LINK_OPTIONS.map((o) => o.medium)).toEqual(['belt', 'pipe']);
    expect(getRememberedLineLinks()).toEqual(['belt', 'pipe']);
    rememberLineLinks(['pipe']);
    expect(getRememberedLineLinks()).toEqual(['pipe']);
    rememberLineLinks(['belt', 'pipe']);
  });
});
