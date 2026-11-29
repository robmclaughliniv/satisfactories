import { IMPORT_REPORT_VERSION, type ImportReport, type SaveHeader } from '@satisfactories/model';

export const sampleHeader: SaveHeader = {
  headerVersion: 14,
  saveVersion: 58,
  buildVersion: 481836,
  saveName: 'Another_autosave_0',
  mapName: 'Persistent_Level',
  sessionName: 'Another',
  playDurationSeconds: 1200,
  saveDateTime: '2026-01-01T00:00:00.000Z',
  saveIdentifier: 'sample-id',
  saveDataHash: 'abc123',
  isCreativeModeEnabled: false,
  isModdedSave: false,
  modMetadata: null,
};

export const sampleReport: ImportReport = {
  reportVersion: IMPORT_REPORT_VERSION,
  tables: { component: 6, buildable: 3, edge: 2, map_marker: 0 },
  categories: { production: 2, logistics: 1, storage: 0 },
  unresolvedClasses: { top: [], distinct: 0, total: 0 },
  unresolvedProductionShare: 0,
  partial: { buildables: 0, components: 1 },
  ports: { connected: 4, unconnected: 1, partial: 1 },
  unknownObjects: { total: 0, stored: 0 },
  foundations: { lightweightInstances: 0, tiled: 0, otherArchitecture: 0 },
  provisionalTransport: { included: true, missingPaths: [] },
  warnings: { total: 0, rawBytesObjects: 0, trailingDataObjects: 0, sample: [] },
  hasMods: false,
  reference: { datasetId: 'test', buildVersion: null, saveIsNewer: false },
  mapTimings: { buildable: 1.5 },
};
