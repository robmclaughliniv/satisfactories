import type { ReferenceDataset } from '../schema';

/**
 * Normalizer for the game's own Docs file: `CommunityResources/Docs/en-US.json`
 * (UTF-16 LE with BOM in the shipped game).
 *
 * Output contract (same `ReferenceDataset` as `fromGreeny`):
 * - `source: "docs"`, `datasetId: "docs-<gameVersion>"`, `buildVersion` set from the caller
 *   (the game's BuildVersion, so it matches a save header).
 * - Keys are short class names (`ClassName` in Docs). Buildings use the `Build_*` actor class.
 * - Fluid amounts converted from the game's mL to **m³** (divide by 1000) using the item's `mForm`.
 * - `durationSec` from `mManufactoringDuration`; variable-power recipes get `powerMW` from
 *   `mVariablePowerConsumptionConstant` / `mVariablePowerConsumptionFactor`.
 * - `somersloopSlots` from `mProductionShardSlotSize` where present.
 *
 * TODO(Step 5b follow-up): implement against a real Docs file from Rob's 1.2 install
 * (early December). Don't guess its parsing before then.
 */
export interface DocsOptions {
  gameVersion: string;
  buildVersion: number | null;
}

export function fromDocs(_buffer: ArrayBuffer | Uint8Array, _opts: DocsOptions): ReferenceDataset {
  throw new Error('fromDocs: not implemented yet (needs a real CommunityResources/Docs/en-US.json)');
}
