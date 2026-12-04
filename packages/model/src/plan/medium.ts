import type { Transport } from '../schema';
import type { PlanMedium } from './tables';

const MEDIUM: Record<Transport, PlanMedium> = {
  Belt: 'belt',
  Pipe: 'pipe',
  Train: 'train',
  Truck: 'truck',
  Drone: 'drone',
  Unset: 'unset',
};

/** v10 `Transport` → plan medium; absent or `Unset` → `unset`. */
export function mediumFromTransport(t: Transport | undefined): PlanMedium {
  return t ? MEDIUM[t] : 'unset';
}
