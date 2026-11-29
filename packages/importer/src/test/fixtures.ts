import type { MapSaveOptions, ParsedSave, SaveHeader } from '@satisfactories/model';
import type { SaveLike, SaveObjectLike } from '../saveLike';

export function header(over: Partial<SaveHeader> = {}): SaveHeader {
  return {
    headerVersion: 14,
    saveVersion: 60,
    buildVersion: 520140,
    saveName: 'Test',
    mapName: 'Persistent_Level',
    sessionName: 'Test session',
    playDurationSeconds: 3600,
    saveDateTime: '2026-11-01T12:00:00.000Z',
    saveIdentifier: 'test-world',
    saveDataHash: 'abc123',
    isCreativeModeEnabled: false,
    isModdedSave: false,
    modMetadata: null,
    ...over,
  };
}

export function opts(over: Partial<MapSaveOptions> = {}): MapSaveOptions {
  return { snapshotId: 'snap-1', importedAt: '2026-11-29T00:00:00.000Z', fileSize: 1234, fileMtime: '2026-11-01T12:00:00.000Z', ...over };
}

export function parsed(save: SaveLike, over: Partial<ParsedSave<SaveLike>> = {}): ParsedSave<SaveLike> {
  return { save, warnings: { rawBytesObjects: 0, trailingDataObjects: 0, messages: [], total: 0 }, decompressedBytes: 0, parseMs: 12.4, ...over };
}

/** Wraps objects in a one-level save. */
export function saveOf(objects: SaveObjectLike[]): SaveLike {
  return { levels: { Persistent_Level: { objects } } };
}

const P = 'Persistent_Level:PersistentLevel.';

export const ref = (pathName: string) => ({ levelName: 'Persistent_Level', pathName });
export const objProp = (name: string, pathName: string) => ({ type: 'ObjectProperty', name, value: ref(pathName) });
export const floatProp = (name: string, value: number) => ({ type: 'FloatProperty', name, value });
export const intProp = (name: string, value: number) => ({ type: 'IntProperty', name, value });
export const enumProp = (name: string, enumName: string, value: string) => ({ type: 'EnumProperty', name, value: { name: enumName, value: `${enumName}::${value}` } });

/** An actor (`SaveEntity`). `id` is the short instance id, e.g. `Build_SmelterMk1_C_1`. */
export function entity(classPath: string, id: string, props: Record<string, unknown> = {}, componentSuffixes: string[] = [], at = { x: 0, y: 0, z: 0 }): SaveObjectLike {
  return {
    type: 'SaveEntity',
    typePath: classPath,
    instanceName: P + id,
    properties: props as SaveObjectLike['properties'],
    transform: { rotation: { x: 0, y: 0, z: 0, w: 1 }, translation: at, scale3d: { x: 1, y: 1, z: 1 } },
    components: componentSuffixes.map((s) => ref(`${P}${id}.${s}`)),
    trailingData: [],
  };
}

export function component(classPath: string, parentId: string, suffix: string, props: Record<string, unknown> = {}, trailingData = [0, 0, 0, 0]): SaveObjectLike {
  return {
    type: 'SaveComponent',
    typePath: classPath,
    instanceName: `${P}${parentId}.${suffix}`,
    parentEntityName: P + parentId,
    properties: props as SaveObjectLike['properties'],
    trailingData,
  };
}

export const key = (id: string) => P + id;

export const CLS = {
  factoryConn: '/Script/FactoryGame.FGFactoryConnectionComponent',
  pipeConn: '/Script/FactoryGame.FGPipeConnectionComponent',
  pipeFactory: '/Script/FactoryGame.FGPipeConnectionFactory',
  inventory: '/Script/FactoryGame.FGInventoryComponent',
  power: '/Script/FactoryGame.FGPowerConnectionComponent',
  smelter: '/Game/FactoryGame/Buildable/Factory/SmelterMk1/Build_SmelterMk1.Build_SmelterMk1_C',
  constructor: '/Game/FactoryGame/Buildable/Factory/ConstructorMk1/Build_ConstructorMk1.Build_ConstructorMk1_C',
  belt: '/Game/FactoryGame/Buildable/Factory/ConveyorBeltMk1/Build_ConveyorBeltMk1.Build_ConveyorBeltMk1_C',
  pipe: '/Game/FactoryGame/Buildable/Factory/Pipeline/Build_Pipeline.Build_Pipeline_C',
  minerMk1: '/Game/FactoryGame/Buildable/Factory/MinerMK1/Build_MinerMk1.Build_MinerMk1_C',
};

export const stack = (itemPath: string, count: number) => ({
  type: 'InventoryStack',
  properties: {
    Item: { type: 'StructProperty', name: 'Item', value: { itemReference: { levelName: '', pathName: itemPath }, itemState: { hasValidStruct: false } } },
    NumItems: { type: 'IntProperty', name: 'NumItems', value: count },
  },
});

export const stacks = (...s: ReturnType<typeof stack>[]) => ({ type: 'StructArrayProperty', name: 'mInventoryStacks', values: s });
