import { describe, expect, test } from 'bun:test';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { ContentFormat, Level } from '@metro/content';
import { buildSidewalkNetwork, isDiveThreat, isHopThreat, isPointOnGroundRoad, isWalkClear, pickNextSidewalkSegment } from '@metro/sim/game/pedestrianRules';
import { intersectionClearanceSpeedLimit, rightOfWaySpeedLimit, STOP_LINE_M } from '@metro/sim/game/trafficRules';
import { RAIL_VIS_W, resolveDeckRailSpans } from '@metro/sim/game/roadDecks';
import { nodeY } from '@metro/sim/game/roadNetwork';
import { placeStreetLamps } from '../src/game/streetLights';
import { createAgentVehicleMesh } from '../src/game/agentVisuals';
import { getVehicleArchetype, VEHICLE_ROSTER } from '@metro/sim/game/vehicles';
import { boxLocalPoint, restRideHeight, StaticBoxCollider } from '@metro/sim/engine/physics';
import type { CityRoadNode } from '@metro/sim/game/cityBake';

function insideBox(b: StaticBoxCollider, x: number, y: number, z: number, pad = 0.05): boolean {
  let px = x;
  let pz = z;
  if (b.turn) {
    const out = { x: 0, z: 0 };
    boxLocalPoint(b.turn, x, z, out);
    px = out.x;
    pz = out.z;
  }
  return (
    y >= b.min.y - pad &&
    y <= b.max.y + pad &&
    px >= b.min.x - pad &&
    px <= b.max.x + pad &&
    pz >= b.min.z - pad &&
    pz <= b.max.z + pad
  );
}

describe('overpass guardrails, clearance & street lights', () => {
  for (const cityId of ['midtown', 'chicago'] as const) {
    test(`${cityId}: 100% visual-to-collider parity on every drawn deck rail and raised junction pad rail`, () => {
      const level = GAME_CONTENT.get(ContentFormat.Level, cityId)!;
      const bake = bakeLevel(level as Level, GAME_CONTENT);
      const nodes = bake.roadGraph.nodes;
      const boxes = bake.baseColliders.filter((c): c is StaticBoxCollider => c.kind === 'box');
      let checkedSides = 0;
      let missingSides = 0;

      // Use cityBuilder's exact (e.a -> e.b) visual orientation to catch any sign/order drift.
      for (const e of bake.deckEdges) {
        const A = nodes[e.a];
        const B = nodes[e.b];
        const dx = B.x - A.x;
        const dz = B.z - A.z;
        const len = Math.hypot(dx, dz);
        if (len < 0.5) continue;
        const ya = nodeY(A);
        const yb = nodeY(B);
        const ux = dx / len;
        const uz = dz / len;
        const rx = uz;
        const rz = -ux;
        const lateralOff = Math.max(0.5, e.halfWidth - RAIL_VIS_W * 0.5);
        const spans = resolveDeckRailSpans(nodes, bake.groundEdges, bake.deckEdges, e, e.a, e.b, RAIL_VIS_W);
        for (const sp of spans) {
          const tMid = (sp.t0 + sp.t1) * 0.5;
          const yMid = ya + (yb - ya) * tMid;
          const mx = A.x + dx * tMid;
          const mz = A.z + dz * tMid;
          for (const [active, sign] of [
            [sp.left, -1],
            [sp.right, 1],
          ] as const) {
            if (!active) continue;
            checkedSides++;
            const px = mx + rx * lateralOff * sign;
            const pz = mz + rz * lateralOff * sign;
            const hit = boxes.some((b) => insideBox(b, px, yMid + 0.5, pz, 0.1));
            if (!hit) missingSides++;
          }
        }
      }

      for (const pr of bake.deckPadRails) {
        checkedSides++;
        const hit = boxes.some((b) => insideBox(b, pr.x, pr.y + pr.visHeight * 0.5, pr.z, 0.1));
        if (!hit) missingSides++;
      }

      expect(checkedSides).toBeGreaterThan(200);
      expect(missingSides).toBe(0);
    }, 15_000);
  }

  test('street lights stay clear of ground road boundary stubs', () => {
    const level = GAME_CONTENT.get(ContentFormat.Level, 'midtown')!;
    const bake = bakeLevel(level as Level, GAME_CONTENT);
    const city = createCitySim(bake);
    const lamps = placeStreetLamps(bake, city);
    expect(lamps.length).toBeGreaterThan(0);

    for (const stub of bake.groundBoundaryStubs) {
      const a = bake.roadGraph.nodes[stub.inner];
      const b = bake.roadGraph.nodes[stub.node];
      if (!a || !b) continue;
      const sx = b.x - a.x;
      const sz = b.z - a.z;
      const sl2 = sx * sx + sz * sz;
      if (sl2 < 1e-4) continue;
      for (const lamp of lamps) {
        if (Math.abs(lamp.y) > 1.5) continue;
        const t = Math.max(0, Math.min(1, ((lamp.x - a.x) * sx + (lamp.z - a.z) * sz) / sl2));
        const px = a.x + sx * t;
        const pz = a.z + sz * t;
        expect(Math.hypot(lamp.x - px, lamp.z - pz)).toBeGreaterThan(stub.halfWidth - 0.5);
      }
    }
  });
});

describe('pedestrian elevation filtering & road keep-out', () => {
  test('ignores dive and hop threats from vehicles elevated on overpasses', () => {
    const overpassCar = { x: 0, y: 6.5, z: 2, vx: 0, vz: -18 };
    expect(isDiveThreat(0, 0, overpassCar)).toBe(false);
    expect(isHopThreat(0, 0, overpassCar)).toBe(false);

    const groundCar = { x: 0, y: 0.5, z: 4, vx: 0, vz: -18 };
    expect(isDiveThreat(0, 0, groundCar)).toBe(true);
  });

  test('filters sidewalk strips that cross ground roads without a crosswalk', () => {
    const nodes: CityRoadNode[] = [
      { id: 0, x: -40, z: 0, neighbors: [1] },
      { id: 1, x: 40, z: 0, neighbors: [0] },
      { id: 2, x: 0, z: -40, neighbors: [3] },
      { id: 3, x: 0, z: 40, neighbors: [2] },
    ];
    const groundEdges = [
      { a: 0, b: 1, halfWidth: 7 },
      { a: 2, b: 3, halfWidth: 7 },
    ];
    expect(isPointOnGroundRoad(nodes, groundEdges, 0, 0)).toBe(true);
    expect(isPointOnGroundRoad(nodes, groundEdges, 30, 30)).toBe(false);

    const net = buildSidewalkNetwork(nodes, [{ a: 0, b: 1, halfWidth: 7 }], [], groundEdges);
    for (const seg of net.segments) {
      const mx = (seg.ax + seg.bx) * 0.5;
      const mz = (seg.az + seg.bz) * 0.5;
      expect(isPointOnGroundRoad(nodes, [groundEdges[1]], mx, mz, -0.5)).toBe(false);
    }
  });

  test('sidewalks stop at a crossing road, and walkers never step over it but on a crosswalk', () => {
    const nodes: CityRoadNode[] = [
      { id: 0, x: -60, z: 0, neighbors: [2] },
      { id: 1, x: 60, z: 0, neighbors: [2] },
      { id: 2, x: 0, z: 0, neighbors: [0, 1, 3, 4] },
      { id: 3, x: 0, z: -60, neighbors: [2] },
      { id: 4, x: 0, z: 60, neighbors: [2] },
    ];
    const roads = [
      { a: 0, b: 2, halfWidth: 7 },
      { a: 2, b: 1, halfWidth: 7 },
      { a: 3, b: 2, halfWidth: 7 },
      { a: 2, b: 4, halfWidth: 7 },
    ];
    const walks = roads.map((e) => ({ ...e, halfWidth: e.halfWidth + 4 }));
    const span = { a: { x: 12, z: -9 }, b: { x: 12, z: 9 }, trafficAxis: 'ew' as const };
    const net = buildSidewalkNetwork(nodes, walks, [{ node: nodes[2], span }], roads);
    // Both sides of each of the four streets, cut back to the corners.
    expect(net.segments.filter((s) => !s.crossing).length).toBe(8);
    for (const s of net.segments) {
      if (s.crossing) continue;
      expect(isWalkClear(net, s.ax, s.az, s.bx, s.bz)).toBe(true);
    }
    // From every corner, whatever comes next is reached without stepping onto a road.
    for (const s of net.segments) {
      for (let seed = 0; seed < 6; seed++) {
        const next = pickNextSidewalkSegment(net, s.bx, s.bz, s.key, seed);
        if (next) expect(isWalkClear(net, s.bx, s.bz, next.ax, next.az)).toBe(true);
      }
    }
  });
});

describe('traffic clearance & merge rules', () => {
  const junction: CityRoadNode = { id: 1, x: 0, z: 0, neighbors: [0, 2, 3, 4] };

  test('green light does not deadlock on a car cruising far past the exit', () => {
    const self = { x: 4.2, z: STOP_LINE_M + 4, headingRad: 0, speedMs: 10 };
    const cruisingFarPast = { x: 4.2, z: -20, headingRad: 0, speedMs: 8 };
    expect(intersectionClearanceSpeedLimit(self, junction, 0, -100, STOP_LINE_M + 4, [self, cruisingFarPast], 15)).toBe(15);
  });

  test('isMerge never yields to a stopped car directly ahead in the same lane', () => {
    const self = { x: 0, z: STOP_LINE_M + 6, headingRad: 0, speedMs: 10 };
    const stoppedAheadSameLane = { x: 0, z: 0, headingRad: 0, speedMs: 0 };
    expect(rightOfWaySpeedLimit(self, junction, { isMerge: true }, STOP_LINE_M + 6, [stoppedAheadSameLane], 16)).toBe(16);
  });
});

describe('vehicle body stance on wheels', () => {
  test('every vehicle body sits planted closer to the wheels while tires still touch ground', () => {
    for (const spec of VEHICLE_ROSTER) {
      const mesh = createAgentVehicleMesh(spec);
      let minY = Infinity;
      for (let i = 1; i < mesh.positions.length; i += 3) minY = Math.min(minY, mesh.positions[i]);
      expect(minY).toBeCloseTo(-restRideHeight(spec), 2);
    }
    const kestrel = getVehicleArchetype('kestrel_gt');
    const mesh = createAgentVehicleMesh(kestrel);
    let minY = Infinity;
    for (let i = 1; i < mesh.positions.length; i += 3) minY = Math.min(minY, mesh.positions[i]);
    expect(minY).toBeCloseTo(-restRideHeight(kestrel), 2);
  });
});
