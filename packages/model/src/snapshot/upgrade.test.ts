import { describe, expect, it } from 'vitest';
import { ComponentRowSchema } from './tables';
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
