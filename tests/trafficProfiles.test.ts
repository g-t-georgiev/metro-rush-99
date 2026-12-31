import { describe, expect, test } from 'bun:test';
import { buildCatalog, ContentFormat } from '@metro/content';
import { KinematicBodyComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { CONTENT_FILES } from '@metro/sim/game/content/contentFiles.generated';
import { getLevel } from '@metro/sim/game/content/levels';
import { DEFAULT_TRAFFIC_PROFILE, trafficProfile } from '@metro/sim/game/content/trafficProfiles';
import { createHonkState, stepHonk } from '@metro/sim/game/honkRules';
import type { CityRoadEdge } from '@metro/sim/game/roadNetwork';
import { kerbOverlap, pickNextNode, turnsStraightBack, type TurningCar, wayCost } from '@metro/sim/game/trafficRouting';
import { followSpeedLimit, sampleTurnSpline } from '@metro/sim/game/trafficRules';
import { turnCurveAim } from '@metro/sim/game/turnCurve';
import { findVehicleSpec } from '@metro/sim/game/vehicles';
import { Simulation } from '@metro/sim/sim/Simulation';

const BUS = trafficProfile('bus');
const node = (id: number, x: number, z: number, neighbors: number[]) => ({ id, x, z, neighbors }) as unknown as CityRoadNode;
const street = (halfWidth: number, laneOffsetM: number) => ({ halfWidth, laneOffsetM }) as unknown as CityRoadEdge;
const carOf = (id: string): TurningCar => {
  const spec = findVehicleSpec(id)!;
  return { profile: trafficProfile(spec.trafficProfile), radiusM: Math.max(4, spec.halfLength * 2), halfWidth: spec.halfWidth, laneOn: (e) => e?.laneOffsetM ?? 4.2 };
};

/** How often each way is taken over many seeds. */
function shares(ways: number[], from: number, costOf?: (to: number) => number): Map<number, number> {
  const out = new Map<number, number>();
  for (let seed = 0; seed < 6000; seed++) {
    const to = pickNextNode(ways, from, seed, costOf);
    out.set(to, (out.get(to) ?? 0) + 1 / 6000);
  }
  return out;
}

describe('traffic profiles', () => {
  test('each vehicle drives by the profile it names, and by the default one without', () => {
    expect(findVehicleSpec('traffic_bus_green')!.trafficProfile).toBe('bus');
    expect(findVehicleSpec('traffic_hauler_maroon')!.trafficProfile).toBe('truck');
    expect(findVehicleSpec('traffic_bison_tan')!.trafficProfile).toBe('pickup');
    expect(findVehicleSpec('traffic_kestrel_silver')!.trafficProfile).toBe('default');
    const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const cars = sim.ecs.query(TrafficBrainComponent, KinematicBodyComponent, RouteFollowerComponent);
    const types = new Set(cars.map((id) => sim.ecs.requireComponent(id, TrafficBrainComponent).profile.id));
    expect([...types].sort()).toEqual(['bus', 'default', 'pickup', 'truck']);
  });

  test('a profile that does not exist is a content error', () => {
    const bad = CONTENT_FILES.map((f) => {
      const data = f.data as { id?: string; ai?: object };
      return data.id === 'traffic_bus_green' ? { ...f, data: { ...data, ai: { ...data.ai, trafficProfile: 'tram' } } } : f;
    });
    const { errors } = buildCatalog(bad);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('ai.trafficProfile: no traffic profile "tram"');
  });

  test('a bus queuing behind a bus stops short of its bumper', () => {
    const halfLength = findVehicleSpec('traffic_bus_green')!.halfLength;
    const at = (gap: number) => followSpeedLimit({ x: 0, z: 0, headingRad: 0, halfLength }, [{ x: 0, z: -(halfLength * 2 + gap), headingRad: 0, halfLength, speedMs: 0 }], 12, BUS.gap);
    expect(at(2)).toBe(0);
    expect(at(10)).toBeGreaterThan(0);
  });

  test('a patient driver honks later at a hold-up, but warns as fast', () => {
    const wait = (why: 'player' | 'oncoming', patience: number): number => {
      const state = createHonkState();
      let t = 0;
      while (!stepHonk(state, why, false, 1 / 60, 0, 7, patience)) t += 1 / 60;
      return t;
    };
    expect(wait('player', BUS.honk.patience)).toBeGreaterThan(wait('player', 1) * 1.4);
    expect(wait('oncoming', BUS.honk.patience)).toBe(wait('oncoming', 1));
  });

  test('a long vehicle goes into a turn from its own lane, and comes out wide of a right one only', () => {
    const nodes = [node(0, 0, 100, [1]), node(1, 0, 0, [0, 2, 3]), node(2, 100, 0, [1]), node(3, -100, 0, [1])];
    const car = (swingM: number) => ({ roadTo: () => ({ lane: 4.2, halfWidth: 9 }), halfRoad: 8, carrot: 8, halfWidth: 1.2, halfLength: 5, swingM, radiusM: 9 });
    const into = (to: number, swingM: number) => turnCurveAim(nodes, { prevNodeId: -1, nextNodeId: to }, nodes[0], nodes[1], 88, car(swingM))!;
    const out = (to: number, swingM: number) => turnCurveAim(nodes, { prevNodeId: 0, nextNodeId: -1 }, nodes[1], nodes[to], 5, car(swingM))!;
    for (const to of [2, 3]) expect(Math.abs(into(to, 1.6).x - into(to, 0).x)).toBeLessThan(0.3);
    expect(out(2, 1.6).z).toBeLessThan(out(2, 0).z - 1);
    expect(out(3, 1.6).z).toBe(out(3, 0).z);
  });

  test('a long vehicle starts a sharp turn sooner, but turns round only at the end of the road', () => {
    const [from, at] = [{ x: 0, z: 100 }, { x: 0, z: 0 }];
    const begun = (to: { x: number; z: number }, radius: number) => sampleTurnSpline(from, at, to, 4.2, 8, 82, 8, radius) !== null;
    const sharp = { x: 80, z: 60 };
    expect(begun(sharp, 0)).toBe(false);
    expect(begun(sharp, 9)).toBe(true);
    // Begun sooner, it would never reach the dead end, and circle in front of it.
    expect(begun(from, 9)).toBe(false);
  });
});

describe('what a way on costs', () => {
  // From the south to a corner: a sharp right into a narrow street, or straight on.
  const nodes = [node(0, 0, 60, [1]), node(1, 0, 0, [0, 2, 3]), node(2, 50, 35, [1]), node(3, 0, -60, [1])];
  const cost = (id: string, to: number) => wayCost(carOf(id), nodes, () => street(5, 2.4), (n) => n.neighbors, -1, 0, 1, to);

  test('the longer the vehicle, the dearer a sharp turn into a narrow street; straight on is free', () => {
    expect(cost('traffic_bus_green', 2)).toBeGreaterThan(cost('traffic_hauler_maroon', 2));
    expect(cost('traffic_hauler_maroon', 2)).toBeGreaterThan(cost('traffic_kestrel_silver', 2));
    expect(cost('traffic_bus_green', 3)).toBe(0);
  });

  test('a turn with room for the vehicle costs nothing', () => {
    expect(kerbOverlap(Math.PI / 2, 10, 10, 9, 1.3)).toBe(0);
    expect(kerbOverlap(0.3, 2, 2, 9, 1.3)).toBe(0);
    expect(kerbOverlap(Math.PI / 2, 2, 2, 9, 1.3)).toBeGreaterThan(1);
  });

  test('a dear way is taken less, never ruled out, and the only way on is always taken', () => {
    const taken = shares([0, 2, 3], 0, (to) => cost('traffic_bus_green', to));
    expect(taken.has(0)).toBe(false);
    expect(taken.get(2)!).toBeGreaterThan(0.01);
    expect(taken.get(2)!).toBeLessThan(0.2);
    expect([...shares([0, 2], 0, () => 50).keys()]).toEqual([2]);
  });

  test('where no way costs more than another, the pick is the one it always was', () => {
    for (let seed = 0; seed < 50; seed++) expect(pickNextNode([4, 5, 6, 7], 5, seed, () => 2)).toBe([4, 6, 7][seed % 3]);
  });

  test('a short link that leads straight back is dear, on it and before it', () => {
    // Up one side of a wide street, over a 12 m link, and down the other.
    const loop = [node(0, 0, 60, [1]), node(1, 0, 0, [0, 2, 4]), node(2, -12, 0, [1, 3]), node(3, -12, 60, [2]), node(4, 0, -60, [1])];
    expect(turnsStraightBack(loop[0], loop[1], loop[2], loop[3])).toBe(true);
    const car = carOf('traffic_kestrel_silver');
    const at = (before: number, from: number, on: number, to: number) => wayCost(car, loop, () => street(8, 3.5), (n) => n.neighbors, before, from, on, to);
    const { turnBackCost } = DEFAULT_TRAFFIC_PROFILE.routing;
    expect(at(-1, 0, 1, 2)).toBe(turnBackCost);
    expect(at(-1, 0, 1, 4)).toBe(0);
    expect(at(0, 1, 2, 3)).toBe(turnBackCost);
    // A real block round is not a turn straight back.
    expect(turnsStraightBack({ x: 0, z: 60 }, { x: 0, z: 0 }, { x: -80, z: 0 }, { x: -80, z: 60 })).toBe(false);
  });
});

test('every traffic type is in the catalogue and extends the default', () => {
  const ids = GAME_CONTENT.all(ContentFormat.TrafficProfile).map((p) => p.id);
  expect(ids).toEqual(['bus', 'default', 'pickup', 'truck']);
  for (const id of ids) if (id !== 'default') expect(trafficProfile(id).extends).toBe('default');
});
