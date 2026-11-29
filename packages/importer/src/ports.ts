import type { ComponentRow } from '@satisfactories/model';
import { enumValue } from './props';
import type { SaveObjectLike } from './saveLike';

export type ComponentKind = ComponentRow['kind'];
export type PortRole = 'input' | 'output' | 'unknown';

/** Component kind from its class (handoff §2). */
export function componentKind(classShort: string, portName: string, isPotential: boolean): ComponentKind {
  if (classShort === 'FGFactoryConnectionComponent') return 'conveyor_port';
  if (classShort === 'FGPipeConnectionComponent' || classShort === 'FGPipeConnectionFactory') return 'pipe_port';
  if (classShort.startsWith('FGInventoryComponent')) {
    return isPotential || /^InventoryPotential/i.test(portName) ? 'potential' : 'inventory';
  }
  if (classShort === 'FGPowerConnectionComponent' || classShort === 'FGPowerInfoComponent') return 'power';
  return 'other';
}

/**
 * Which way a port faces.
 * 1. `mDirection` (`FCD_INPUT` / `FCD_OUTPUT`) when the save has it. Release-032 (SV46) writes it on
 *    belt and lift `ConveyorAny*` ports; 1.2 saves leave it out (spike round 2).
 * 2. The port name: `Output*` / `*Output*` → output, `Input*` / `*Input*` → input (case-insensitive:
 *    `InPut3` occurs on 265.sav).
 * 3. Belts and lifts: `ConveyorAny0` is the input end and `ConveyorAny1` the output end. On
 *    Release-032 all 434 `ConveyorAny*` ports with `mDirection` follow this, and on 265.sav and
 *    Ported-11-to-12-Exp no `ConveyorAny0` is ever connected to another `ConveyorAny0`.
 */
export function portRole(port: SaveObjectLike, portName: string, kind: ComponentKind): PortRole {
  const dir = enumValue(port, 'mDirection');
  if (dir === 'FCD_INPUT') return 'input';
  if (dir === 'FCD_OUTPUT') return 'output';
  if (/output/i.test(portName)) return 'output';
  if (/input/i.test(portName)) return 'input';
  if (kind === 'conveyor_port') {
    if (portName === 'ConveyorAny0') return 'input';
    if (portName === 'ConveyorAny1') return 'output';
  }
  return 'unknown';
}

/**
 * Orders a connected pair as from → to. Returns `known: false` when neither end decides it
 * (e.g. two pipe `Connection*` ports); the pair then keeps the given order.
 */
export function orderPair<T>(a: T, aRole: PortRole, b: T, bRole: PortRole): { from: T; to: T; known: boolean } {
  if (aRole === 'output' && bRole !== 'output') return { from: a, to: b, known: true };
  if (bRole === 'output' && aRole !== 'output') return { from: b, to: a, known: true };
  if (aRole === 'input' && bRole === 'unknown') return { from: b, to: a, known: true };
  if (bRole === 'input' && aRole === 'unknown') return { from: a, to: b, known: true };
  return { from: a, to: b, known: false };
}
