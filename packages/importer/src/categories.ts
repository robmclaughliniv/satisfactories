import type { BuildableRow } from '@satisfactories/model';
import type { ReferenceBuilding } from '@satisfactories/reference';

export type BuildableCategory = BuildableRow['category'];

/** How a buildable's category was decided, for the report. */
export type CategorySource = 'reference' | 'prefix' | 'known_other' | 'unresolved';

const REFERENCE_CATEGORY: Record<ReferenceBuilding['category'], BuildableCategory> = {
  production: 'production',
  extraction: 'extractor',
  power: 'generator',
};

/**
 * Class-prefix fallback (handoff §2), tested in order against the short class with its `Build_`
 * prefix removed (case-insensitive, so modded `build_Beltmk7_C` matches too).
 */
/** Non-factory buildings whose names start like a logistics prefix; checked before `PREFIX_RULES`. */
const OTHER_BEFORE_PREFIX = /^(ConveyorMonitor|PipelineFlowIndicator)/i;

const PREFIX_RULES: [RegExp, BuildableCategory][] = [
  // stations before logistics so `TrainDockingStation` doesn't hit a broader rule
  [/^(TrainStation|TrainDockingStation|TrainPlatform|TruckStation|DroneStation)/i, 'station'],
  [/^(Conveyor|Belt|Pipeline|PipeSupport|PipeHyper|HyperTube|PipeHyperSupport|Valve|FoundationPassthrough|HyperPole|PipelineJunction|PipelinePump|RailroadTrack|RailroadSwitch|RailroadBlockSignal|RailroadPathSignal|RailroadEndStop|LiftPipe)/i, 'logistics'],
  [/^(Storage|CentralStorage|IndustrialTank|PipeStorageTank)/i, 'storage'],
  [/^(Generator|AlienPower)/i, 'generator'],
  [/^(Power|PriorityPowerSwitch)/i, 'power'],
  [/^(Miner|WaterPump|OilPump|Fracking|.*Extractor)/i, 'extractor'],
];

/**
 * Buildables that are known and belong in `other`: the HUB and other special buildings,
 * architecture, decoration, signs and lights. They are not listed as unresolved.
 */
const KNOWN_OTHER =
  /^(HubTerminal|TradingPost|RadarTower|TreeGiftProducer|WorkBench|Workshop|Mam|SpaceElevator|ResourceSink|Blueprint|Potty|Portal|LookoutTower|Ladder|Foundation|Flat_|Floor|Ramp|QuarterPipe|DownQuarterPipe|InvertedRamp|Wall|Pillar|Beam|Fence|ChainLinkFence|TarpFence|Barrier|Concrete_Barrier|Railing|Catwalk|Walkway|Stair|Roof|Window|Door|Gate|Frame|SignPole|StandaloneWidgetSign|Sign|StreetLight|LightsControlPanel|FloodlightPole|FloodlightWall|CeilingLight|Snowman|XmassTree|Xmass|WreathDecor|CandyCane|Fireworks|Calendar|Speakers|ConveyorMonitor|Elevator|JumpPad|LandingPad|Converter_Unpowered|Locker|Decor|Statue|Set_|Pole|PipelineFlowIndicator|ResourceSinkShop|Mirror|PersonalStorage)/i;

const VEHICLE_SHORT = /^(BP_Locomotive_C|BP_FreightWagon_C|BP_Tractor_C|BP_Truck_C|BP_Explorer_C|BP_Golfcart_C|BP_GolfcartGold_C|BP_DroneTransport_C|Testa_BP_WB_C)$/;

/** True for vehicles that are stored as `buildable` rows (category `vehicle`). */
export function isVehicleClass(classShort: string, classPath: string): boolean {
  if (VEHICLE_SHORT.test(classShort)) return true;
  // other vehicles under /Buildable/Vehicle/, except the logical train consist and path points
  return classPath.includes('/Buildable/Vehicle/') && !/^(BP_Train_C|BP_VehicleTargetPoint_C)$/.test(classShort) && /^BP_/.test(classShort);
}

/** True for placed `Build_*` actors (any case: mods and `BUILD_Potty_mk1_C` exist). */
export function isBuildClass(classShort: string): boolean {
  return /^build_/i.test(classShort);
}

export function categorize(
  classShort: string,
  classPath: string,
  getBuilding: (cls: string) => ReferenceBuilding | undefined,
): { category: BuildableCategory; source: CategorySource } {
  if (isVehicleClass(classShort, classPath)) return { category: 'vehicle', source: 'prefix' };
  const ref = getBuilding(classShort);
  if (ref) return { category: REFERENCE_CATEGORY[ref.category], source: 'reference' };
  const bare = classShort.replace(/^build_/i, '');
  if (OTHER_BEFORE_PREFIX.test(bare)) return { category: 'other', source: 'known_other' };
  for (const [re, category] of PREFIX_RULES) if (re.test(bare)) return { category, source: 'prefix' };
  if (KNOWN_OTHER.test(bare)) return { category: 'other', source: 'known_other' };
  return { category: 'other', source: 'unresolved' };
}

/** Foundations and floors, which `foundation_tile` aggregates (handoff §2). */
export function isFoundationOrFloor(classShort: string): boolean {
  return /^build_(Foundation(?!Passthrough)|Flat_Frame|Floor)/i.test(classShort);
}
