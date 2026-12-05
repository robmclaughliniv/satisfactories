/**
 * Network geometry (transport-map-layers-plan.md). Spline and target-point shapes follow the parser's
 * output for Release-032: `mSplineData` is a StructArrayProperty of `SplinePointData`, each with
 * `Location`, `ArriveTangent` and `LeaveTangent` vectors in the actor's local space.
 */
import { describe, expect, it } from 'vitest';
import { hermite, mapNetworks, pathRow, rotate, sampleSpline, wireEnds } from './networks';
import type { SaveObjectLike } from './saveLike';
import { entity, key, objProp } from './test/fixtures';

const RAIL = '/Game/FactoryGame/Buildable/Factory/Train/Track/Build_RailroadTrack.Build_RailroadTrack_C';
const RAIL_INT = '/Game/FactoryGame/Buildable/Factory/Train/Track/Build_RailroadTrackIntegrated.Build_RailroadTrackIntegrated_C';
const TUBE = '/Game/FactoryGame/Buildable/Factory/PipeHyper/Build_PipeHyper.Build_PipeHyper_C';
const TUBE_START = '/Game/FactoryGame/Buildable/Factory/PipeHyperStart/Build_PipeHyperStart.Build_PipeHyperStart_C';
const TARGET = '/Game/FactoryGame/Buildable/Vehicle/BP_VehicleTargetPoint.BP_VehicleTargetPoint_C';
const LIST = '/Script/FactoryGame.FGDrivingTargetList';
const SAVED_PATH = '/Script/FactoryGame.FGSavedWheeledVehiclePath';
const BELT5 = '/Game/FactoryGame/Buildable/Factory/ConveyorBeltMk5/Build_ConveyorBeltMk5.Build_ConveyorBeltMk5_C';
const LIFT5 = '/Game/FactoryGame/Buildable/Factory/ConveyorLiftMk5/Build_ConveyorLiftMk5.Build_ConveyorLiftMk5_C';
const POWER_LINE = '/Game/FactoryGame/Buildable/Factory/PowerLine/Build_PowerLine.Build_PowerLine_C';
const PIPE2 = '/Game/FactoryGame/Buildable/Factory/PipelineMk2/Build_PipelineMK2.Build_PipelineMK2_C';
const PIPE1_BARE = '/Game/FactoryGame/Buildable/Factory/Pipeline/Build_Pipeline_NoIndicator.Build_Pipeline_NoIndicator_C';
const PIPE_JUNCTION = '/Game/FactoryGame/Buildable/Factory/PipeJunction/Build_PipelineJunction_Cross.Build_PipelineJunction_Cross_C';
const PIPE_NETWORK = '/Script/FactoryGame.FGPipeNetwork';
const LIGHTS = '/Game/FactoryGame/Events/Christmas/Buildings/XmassLightsLine/Build_XmassLightsLine.Build_XmassLightsLine_C';

const v = (x: number, y: number, z = 0) => ({ x, y, z });
const vecProp = (name: string, value: { x: number; y: number; z: number }) => ({ type: 'StructProperty', name, value });
const splinePoint = (loc: ReturnType<typeof v>, arrive: ReturnType<typeof v>, leave: ReturnType<typeof v>) => ({
  type: 'SplinePointData',
  properties: { Location: vecProp('Location', loc), ArriveTangent: vecProp('ArriveTangent', arrive), LeaveTangent: vecProp('LeaveTangent', leave) },
});
const spline = (...pts: ReturnType<typeof splinePoint>[]) => ({ mSplineData: { type: 'StructArrayProperty', name: 'mSplineData', values: pts } });

/** A power line's `mWireInstances`: one instance with two world locations. */
const wireProps = (a: ReturnType<typeof v>, b: ReturnType<typeof v>) => ({
  mWireInstances: {
    type: 'StructArrayProperty',
    name: 'mWireInstances',
    values: [{ type: 'WireInstance', properties: { Locations: [vecProp('Locations', a), vecProp('Locations', b)] } }],
  },
});

/** A straight piece along +x: tangents equal the chord, so the Hermite curve is the line itself. */
const straight = (cls: string, id: string, lengthCm: number, at = v(0, 0)) =>
  entity(cls, id, spline(splinePoint(v(0, 0), v(lengthCm, 0), v(lengthCm, 0)), splinePoint(v(lengthCm, 0), v(lengthCm, 0), v(lengthCm, 0))), [], at);

const byNameOf = (objs: SaveObjectLike[]) => new Map(objs.map((o) => [o.instanceName, o]));

describe('rotate / hermite', () => {
  it('rotates a vector by a quaternion (90° about z)', () => {
    const s = Math.SQRT1_2;
    const r = rotate({ x: 0, y: 0, z: s, w: s }, v(100, 0));
    expect(r.x).toBeCloseTo(0);
    expect(r.y).toBeCloseTo(100);
  });

  it('hits both end points and bends toward the tangents', () => {
    const p0 = v(0, 0);
    const p1 = v(1000, 0);
    expect(hermite(p0, v(0, 2000), p1, v(0, -2000), 0)).toEqual(p0);
    const end = hermite(p0, v(0, 2000), p1, v(0, -2000), 1);
    expect(end.x).toBeCloseTo(1000);
    expect(end.y).toBeCloseTo(0);
    // Both tangents point "up then back down", so the middle sits above the chord.
    expect(hermite(p0, v(0, 2000), p1, v(0, -2000), 0.5).y).toBeGreaterThan(0);
  });
});

describe('sampleSpline', () => {
  it('moves local points by the actor position and samples about every 10 m', () => {
    const raw = sampleSpline(straight(RAIL, 'Build_RailroadTrack_C_1', 5000, v(10000, 20000)))!;
    expect(raw.slice(0, 2)).toEqual([10000, 20000]);
    expect(raw.slice(-2)).toEqual([15000, 20000]);
    expect(raw.length / 2).toBe(6); // start + 5 samples of 10 m
  });

  it('applies the actor rotation to points and tangents', () => {
    const s = Math.SQRT1_2;
    const piece = straight(RAIL, 'Build_RailroadTrack_C_2', 2000, v(0, 0));
    piece.transform!.rotation = { x: 0, y: 0, z: s, w: s };
    const raw = sampleSpline(piece)!;
    expect(raw[raw.length - 2]).toBeCloseTo(0);
    expect(raw[raw.length - 1]).toBeCloseTo(2000);
  });

  it('returns null with fewer than two points or no transform', () => {
    expect(sampleSpline(entity(RAIL, 'Build_RailroadTrack_C_3', spline(splinePoint(v(0, 0), v(1, 0), v(1, 0)))))).toBeNull();
    const noTransform = straight(RAIL, 'Build_RailroadTrack_C_4', 1000);
    delete noTransform.transform;
    expect(sampleSpline(noTransform)).toBeNull();
  });
});

describe('pathRow', () => {
  it('rounds to metres, drops repeats and measures length and box', () => {
    const row = pathRow('truck', 'k', 'Coal run', [0, 0, 40, 30, 1000, 0, 1020, 10, 1000, 2000])!;
    expect(row.coords).toEqual([0, 0, 1000, 0, 1000, 2000]);
    expect(row.length_m).toBe(30);
    expect([row.min_x, row.min_y, row.max_x, row.max_y]).toEqual([0, 0, 1000, 2000]);
  });

  it('drops points that sit on a straight run, but keeps a turn back', () => {
    expect(pathRow('belt', 'k', '', [0, 0, 1000, 0, 2000, 0, 2000, 500])!.coords).toEqual([0, 0, 2000, 0, 2000, 500]);
    expect(pathRow('belt', 'k', '', [0, 0, 2000, 0, 1000, 0])!.coords).toEqual([0, 0, 2000, 0, 1000, 0]);
  });

  it('is null when everything rounds onto one point', () => {
    expect(pathRow('rail', 'k', '', [0, 0, 20, 20])).toBeNull();
  });
});

describe('mapNetworks', () => {
  it('reads rail (both track classes) and tubes, ignoring tube entrances', () => {
    const objs = [
      straight(RAIL, 'Build_RailroadTrack_C_1', 3000),
      straight(RAIL_INT, 'Build_RailroadTrackIntegrated_C_1', 2000, v(3000, 0)),
      straight(TUBE, 'Build_PipeHyper_C_1', 1500, v(0, 5000)),
      entity(TUBE_START, 'Build_PipeHyperStart_C_1', {}, [], v(0, 5000)),
    ];
    const { paths, skipped } = mapNetworks(objs, byNameOf(objs));
    expect(paths.map((p) => [p.kind, p.length_m])).toEqual([
      ['rail', 20], // sorted by key: ...TrackIntegrated_C_1 before ...Track_C_1
      ['rail', 30],
      ['hypertube', 15],
    ]);
    expect(skipped).toEqual({ rail: 0, hypertube: 0, truck: 0, belt: 0, pipe: 0, power: 0 });
  });

  it('reads belts with their tier and power lines from their two wire ends, but not lifts or light strings', () => {
    const wire = (cls: string, id: string, a: ReturnType<typeof v>, b: ReturnType<typeof v>) =>
      entity(cls, id, wireProps(a, b), [], a);
    const objs = [
      straight(BELT5, 'Build_ConveyorBeltMk5_C_1', 1200, v(0, 9000)),
      entity(LIFT5, 'Build_ConveyorLiftMk5_C_1', {}, [], v(0, 9000)),
      wire(POWER_LINE, 'Build_PowerLine_C_1', v(0, 0, 300), v(3000, 4000, 500)),
      wire(LIGHTS, 'Build_XmassLightsLine_C_1', v(0, 0), v(1000, 0)),
      entity(POWER_LINE, 'Build_PowerLine_C_2'),
      wire(POWER_LINE, 'Build_PowerLine_C_3', v(500, 500, 0), v(500, 500, 2800)),
    ];
    const { paths, skipped } = mapNetworks(objs, byNameOf(objs));
    expect(paths.map((p) => [p.kind, p.name, p.coords, p.length_m])).toEqual([
      ['belt', 'Mk5', [0, 9000, 1200, 9000], 12],
      ['power', '', [0, 0, 3000, 4000], 50],
    ]);
    expect(skipped).toMatchObject({ belt: 0, power: 1 });
  });

  it('reads pipes (Mk1 and Mk2, with or without indicators) with the fluid their network holds', () => {
    const network = (id: string, fluid: string | null, members: string[]) =>
      entity(PIPE_NETWORK, id, {
        ...(fluid ? { mFluidDescriptor: objProp('mFluidDescriptor', `/Game/FactoryGame/Resource/RawResources/${fluid}.${fluid}_C`) } : {}),
        mFluidIntegrantScriptInterfaces: {
          type: 'ObjectArrayProperty',
          name: 'mFluidIntegrantScriptInterfaces',
          values: members.map((m) => ({ levelName: 'Persistent_Level', pathName: key(m) })),
        },
      });
    const objs = [
      // the network comes first here: the fluid is filled in after every pipe is read
      network('FGPipeNetwork_1', 'Desc_Water', ['Build_PipelineMK2_C_1', 'Build_PipelineJunction_Cross_C_1']),
      straight(PIPE2, 'Build_PipelineMK2_C_1', 800, v(0, 2000)),
      straight(PIPE1_BARE, 'Build_Pipeline_NoIndicator_C_1', 600, v(0, 4000)),
      straight(PIPE2, 'Build_PipelineMK2_C_2', 400, v(0, 6000)),
      entity(PIPE_JUNCTION, 'Build_PipelineJunction_Cross_C_1', {}, [], v(0, 2000)),
      entity(PIPE2, 'Build_PipelineMK2_C_3'),
      network('FGPipeNetwork_2', null, ['Build_PipelineMK2_C_2']),
      network('FGPipeNetwork_3', 'Desc_LiquidOil', ['Build_Pipeline_NoIndicator_C_1']),
    ];
    const { paths, skipped } = mapNetworks(objs, byNameOf(objs));
    expect(paths.map((p) => [p.kind, p.name, p.coords, p.length_m])).toEqual([
      ['pipe', 'Desc_Water_C', [0, 2000, 800, 2000], 8],
      ['pipe', '', [0, 6000, 400, 6000], 4], // its network holds no fluid yet
      ['pipe', 'Desc_LiquidOil_C', [0, 4000, 600, 4000], 6],
    ]);
    expect(skipped.pipe).toBe(1);
  });

  it('wireEnds reads both struct-wrapped and bare locations', () => {
    expect(wireEnds(entity(POWER_LINE, 'w', wireProps(v(1, 2), v(3, 4))))).toEqual([1, 2, 3, 4]);
    const bare = entity(POWER_LINE, 'w2', {
      mWireInstances: { type: 'StructArrayProperty', name: 'mWireInstances', values: [{ type: 'WireInstance', properties: { Locations: [v(5, 6), v(7, 8)] } }] },
    });
    expect(wireEnds(bare)).toEqual([5, 6, 7, 8]);
    expect(wireEnds(entity(POWER_LINE, 'w3'))).toBeNull();
  });

  it('counts a piece with no spline as skipped', () => {
    const objs = [entity(TUBE, 'Build_PipeHyper_C_9')];
    expect(mapNetworks(objs, byNameOf(objs)).skipped.hypertube).toBe(1);
  });

  it('walks a truck target list and names it from its saved path', () => {
    const pts = [v(0, 0), v(10000, 0), v(10000, 10000)].map((at, i) =>
      entity(TARGET, `BP_VehicleTargetPoint_C_${i}`, i < 2 ? { mNext: objProp('mNext', key(`BP_VehicleTargetPoint_C_${i + 1}`)) } : {}, [], at),
    );
    const list = entity(LIST, 'FGDrivingTargetList_1', {
      mFirst: objProp('mFirst', key('BP_VehicleTargetPoint_C_0')),
      mLast: objProp('mLast', key('BP_VehicleTargetPoint_C_2')),
    });
    const saved = entity(SAVED_PATH, 'FGSavedWheeledVehiclePath_1', {
      mPathName: { type: 'StrProperty', name: 'mPathName', value: 'Coal run' },
      mTargetList: objProp('mTargetList', key('FGDrivingTargetList_1')),
    });
    const objs = [...pts, list, saved];
    const { paths } = mapNetworks(objs, byNameOf(objs));
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatchObject({ kind: 'truck', name: 'Coal run', coords: [0, 0, 10000, 0, 10000, 10000], length_m: 200 });
  });

  it('stops at a loop in the target chain and at a missing point', () => {
    const a = entity(TARGET, 'BP_VehicleTargetPoint_C_a', { mNext: objProp('mNext', key('BP_VehicleTargetPoint_C_b')) }, [], v(0, 0));
    const b = entity(TARGET, 'BP_VehicleTargetPoint_C_b', { mNext: objProp('mNext', key('BP_VehicleTargetPoint_C_a')) }, [], v(5000, 0));
    const loop = entity(LIST, 'FGDrivingTargetList_loop', { mFirst: objProp('mFirst', key('BP_VehicleTargetPoint_C_a')) });
    const broken = entity(LIST, 'FGDrivingTargetList_broken', { mFirst: objProp('mFirst', key('BP_VehicleTargetPoint_C_gone')) });
    const objs = [a, b, loop, broken];
    const { paths, skipped } = mapNetworks(objs, byNameOf(objs));
    expect(paths.map((p) => p.coords)).toEqual([[0, 0, 5000, 0]]);
    expect(skipped.truck).toBe(1);
  });
});
