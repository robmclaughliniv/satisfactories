import type { Status, Transport, StationType, StationRole } from '@satisfactories/model';

// Persisted data shapes live in @satisfactories/model — re-exported here
// so the rest of the app keeps importing from types.ts.
export type {
  Status,
  Transport,
  StationType,
  StationRole,
  Vehicle,
  Station,
  OutputAllocation,
  Row,
  RowDestination,
  RowSource,
  Section,
  LocalInput,
  Factory,
  Route,
  World,
  WorldTemplate,
  PersistedStateV2,
} from '@satisfactories/model';

export type Screen = 'map' | 'factory' | 'factories' | 'rollup' | 'reference' | 'worlds' | 'snapshot';

export interface RecipeIO {
  item: string;
  rate: number;
}

export interface Recipe {
  id: string;
  name: string;
  building: string;
  power: number;
  inputs: RecipeIO[];
  outputs: RecipeIO[];
  alt: boolean;
}

export type MapFocus =
  | { type: 'factory'; id: string }
  | { type: 'route'; key: string }
  | null;

export type MapLock = { type: 'factory'; id: string } | null;

export interface PickerState {
  mode: 'add' | 'edit';
  factoryId: string;
  sectionId: string;
  rowId: string | null;
}

export interface FactoryModalState {
  factoryId?: string;
  /**
   * Phase 2.2: a new factory started from a drawn outline (world cm). Saving creates the factory
   * with its pin at the outline's centre, then saves the outline (`drawFactoryShape`).
   */
  /** `overSave`: drawn over a linked save's machines (starts Operational, no stock tagline). */
  shape?: { polygon: { x: number; y: number }[]; overSave?: boolean };
  name: string;
  color: string;
  status: Status;
  tagline: string;
  tier: string;
  tags: string;
  cover: string;
}

export interface RouteModalState {
  from: string;
  to: string;
  item: string;
  rate: number | string;
  t: Transport;
  editingId?: string;
  /** When true, fields are locked — used for viewing an incoming route from the destination. */
  readOnly?: boolean;
}

export interface LocalInputModalState {
  factoryId: string;
  item: string;
  rate: number | string;
  t: Transport;
  editingId?: string;
}

export interface AddExportResourceModalState {
  factoryId: string;
  item: string;
}

export interface AddReceivingStationModalState {
  factoryId: string;
  item: string;
}

export interface StationVehicleDraft {
  id: string;
  destinationStationId: string | null;
}

export interface StationEditModalState {
  factoryId: string;
  /** null = create new station */
  stationId: string | null;
  resourceId: string;
  role: StationRole;
  name: string;
  type: StationType;
  totalRate: number | string;
  vehicles: StationVehicleDraft[];
}
