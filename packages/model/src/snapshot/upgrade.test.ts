import { describe, expect, it } from 'vitest';
import { ComponentRowSchema, DroneRouteRowSchema, PlatformRowSchema, StationRowSchema } from './tables';
import { upgradeSnapshotTableRows } from './upgrade';

const v2Component = {
  id: 1,
  snapshot_id: 's',
  key: 'Build_X_C_1.Output0',
  parent_id: 1,
  class_short: 'FGFactoryConnectionComponent',
  kind: 'conveyor_port',
  port_name: 'Output0',
};

describe('upgradeSnapshotTableRows', () => {
  it('gives v2 component rows connection_state null so they validate', () => {
    expect(ComponentRowSchema.safeParse(v2Component).success).toBe(false);
    const out = upgradeSnapshotTableRows({ component: [v2Component], buildable: [] });
    expect(ComponentRowSchema.parse(out.component[0]).connection_state).toBeNull();
  });

  it('keeps v3 rows and other tables as they are', () => {
    const tables = { component: [{ ...v2Component, connection_state: 'connected' }], edge: [] };
    expect(upgradeSnapshotTableRows(tables)).toBe(tables);
    expect(upgradeSnapshotTableRows({ edge: [] })).toEqual({ edge: [] });
  });
});

describe('upgradeSnapshotTableRows v3 → v4', () => {
  it('gives v3 transport rows the new columns as null', () => {
    const out = upgradeSnapshotTableRows({
      station: [{ snapshot_id: 's', key: 'S', buildable_id: 1, type: 'truck', name: '' }],
      platform: [{ snapshot_id: 's', key: 'P', station_key: 'S', index: 1, medium: 'solid', mode: 'unknown' }],
      drone_route: [{ snapshot_id: 's', port_key: 'A', destination_port_key: 'B' }],
    });
    expect(StationRowSchema.parse(out.station[0]).mode).toBeNull();
    expect(PlatformRowSchema.parse(out.platform[0])).toMatchObject({ mode: 'unknown', smoothed_rate: null });
    expect(DroneRouteRowSchema.parse(out.drone_route[0])).toMatchObject({ trip_seconds: null, items_in_per_trip: null, items_out_per_trip: null });
  });
});
