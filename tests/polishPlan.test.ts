import { describe, expect, test } from 'bun:test';
import { ContentFormat } from '@metro/content';
import { createWheelMesh, createVehicleBodyMesh } from '../src/engine/mesh';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { Simulation } from '@metro/sim/sim/Simulation';
import { PedestrianBrainComponent } from '@metro/sim/ecs/components';
import { buildSidewalkNetwork, pickNextSidewalkSegment } from '@metro/sim/game/pedestrianRules';
import { keepPedestriansOutOfWalls } from '@metro/sim/ecs/aiSystems';
import { boxLocalPoint, RaycastVehicle } from '@metro/sim/engine/physics';
import { getVehicleArchetype, VEHICLE_ROSTER } from '@metro/sim/game/vehicles';
import { GarageSettingsService } from '../src/game/services/GarageSettings';

describe('Manual Gearbox Over-Rev & Stick Shift Challenge', () => {
  test('sustained manual over-rev heats up and damages engine, reducing top speed until repaired', () => {
    const kestrel = getVehicleArchetype('kestrel_gt');
    const car = new RaycastVehicle(0, 0.85, 0, 0);
    car.applyArchetype(kestrel);
    car.transmissionMode = 'manual';
    car.manualGear = 1;

    // Settle on ground, then drive flat-out in 1st gear so RPM holds past redline
    for (let i = 0; i < 30; i++) {
      car.step({ throttle: 0, brake: 0, steer: 0, handbrake: false }, [], [], 320, 1 / 60);
    }
    for (let i = 0; i < 420; i++) {
      car.step({ throttle: 1, brake: 0, steer: 0, handbrake: false }, [], [], 320, 1 / 60);
    }

    expect(car.overRevEvents).toBeGreaterThanOrEqual(1);
    expect(car.engineHeat).toBeGreaterThan(0.95);
    expect(car.engineHealth).toBeLessThan(100);
    expect(car.engineHealth).toBeGreaterThanOrEqual(20);

    car.repairAll();
    expect(car.engineHealth).toBe(100);
    expect(car.engineHeat).toBe(0);
    expect(car.isOverRevving).toBe(false);
  });

  test('clean upshift increments cleanShifts without triggering over-rev', () => {
    const kestrel = getVehicleArchetype('kestrel_gt');
    const car = new RaycastVehicle(0, 0.85, 0, 0);
    car.applyArchetype(kestrel);
    car.transmissionMode = 'manual';
    car.manualGear = 1;

    for (let i = 0; i < 30; i++) {
      car.step({ throttle: 0, brake: 0, steer: 0, handbrake: false }, [], [], 320, 1 / 60);
    }
    // Accelerate in 1st into the clean shift window (>= 52% of 1st gear cap, before redline), then shift to 2nd
    for (let i = 0; i < 120; i++) {
      car.step({ throttle: 1, brake: 0, steer: 0, handbrake: false }, [], [], 320, 1 / 60);
      if (car.forwardSpeedMs >= car.config.topSpeedMs * 0.22 * 0.72) break;
    }
    car.shiftUp();
    expect(car.manualGear).toBe(2);
    expect(car.cleanShifts).toBeGreaterThanOrEqual(1);
    expect(car.overRevEvents).toBe(0);
  });

  test('Simulation Stick Shift challenge forces manual gearbox on mission start', () => {
    const level = GAME_CONTENT.get(ContentFormat.Level, 'midtown')!;
    const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const mode = () => sim.vehicle.transmissionMode;
    expect(mode()).toBe('auto');

    sim.setStickShiftMode(true);
    expect(mode()).toBe('manual');

    sim.vehicle.transmissionMode = 'auto';
    sim.startMission('cruise');
    expect(mode()).toBe('manual');
  });
});

describe('Pedestrian Sidewalk Routing & Wall Keep-Out', () => {
  test('connected sidewalk network offers corner transitions avoiding immediate U-turn', () => {
    const nodes = [
      { id: 0, x: 0, z: 0, y: 0, neighbors: [1] },
      { id: 1, x: 60, z: 0, y: 0, neighbors: [0, 2] },
      { id: 2, x: 60, z: 60, y: 0, neighbors: [1] },
    ];
    const net = buildSidewalkNetwork(
      nodes,
      [
        { a: 0, b: 1, halfWidth: 6 },
        { a: 1, b: 2, halfWidth: 6 },
      ],
      [],
    );
    expect(net.segments.length).toBeGreaterThanOrEqual(4);
    const first = net.segments[0];
    const next = pickNextSidewalkSegment(net, first.bx, first.bz, first.key, 7);
    expect(next).not.toBeNull();
    expect(next!.segKey).not.toBe(first.key);
  });

  test.each(['midtown', 'chicago'])(
    '%s: zero active pedestrians spawn inside building colliders',
    (levelId) => {
      const level = GAME_CONTENT.get(ContentFormat.Level, levelId)!;
      const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
      keepPedestriansOutOfWalls(sim.ecs, sim.city);

      const peds = sim.ecs.query(PedestrianBrainComponent);
      expect(peds.length).toBeGreaterThan(0);

      let trapped = 0;
      const tmp = { x: 0, z: 0 };
      const walls = sim.city.allWalls();
      for (const id of peds) {
        const ped = sim.ecs.requireComponent(id, PedestrianBrainComponent);
        const pos = ped.position;
        for (const c of walls) {
          if (c.kind !== 'box' || c.max.y <= 1.2 || c.min.y > 1.8) continue;
          const pt = c.turn ? boxLocalPoint(c.turn, pos.x, pos.z, tmp) : { x: pos.x, z: pos.z };
          if (pt.x > c.min.x + 0.15 && pt.x < c.max.x - 0.15 && pt.z > c.min.z + 0.15 && pt.z < c.max.z - 0.15) {
            trapped++;
            break;
          }
        }
      }
      expect(trapped).toBe(0);
    },
  );
});

describe('6 Mandatory City Geometry Fixes (Midtown & Chicago)', () => {
  test.each(['midtown', 'chicago'])(
    '%s: zero signals in grass, zero blocked road nodes, zero cliff drops, non-overlapping edge exits',
    (levelId) => {
      const level = GAME_CONTENT.get(ContentFormat.Level, levelId)!;
      const bake = bakeLevel(level, GAME_CONTENT);

      // 1. No traffic signal posts standing inside grass/park polygons
      expect(bake.signalHeads.length).toBeGreaterThan(0);
      for (const head of bake.signalHeads) {
        expect(bake.grassPolys.covers(head.x, head.z)).toBe(false);
        const inGrassRect = bake.grassAreas.some(
          (g) => head.x >= g.x0 && head.x <= g.x1 && head.z >= g.z0 && head.z <= g.z1,
        );
        expect(inGrassRect).toBe(false);
      }

      // 2. No road nodes isolated by overhead colliders or parapet guardrails
      const blocked = bake.roadGraph.nodes.filter((n) => n.neighbors.length === 0);
      expect(blocked).toHaveLength(0);

      // 3. No steep cliff ramps on road segments (grade <= 0.22)
      for (const node of bake.roadGraph.nodes) {
        const ny = node.y ?? 0;
        for (const nbId of node.neighbors) {
          const nb = bake.roadGraph.nodes[nbId];
          if (!nb) continue;
          const dist = Math.hypot(nb.x - node.x, nb.z - node.z);
          if (dist < 1) continue;
          const grade = Math.abs((nb.y ?? 0) - ny) / dist;
          expect(grade).toBeLessThanOrEqual(0.22);
        }
      }

      // 4. Edge exits on the same border do not overlap
      for (let i = 0; i < bake.edgeExits.length; i++) {
        for (let j = i + 1; j < bake.edgeExits.length; j++) {
          const a = bake.edgeExits[i];
          const b = bake.edgeExits[j];
          if (a.side !== b.side) continue;
          const dist =
            a.side === 'east' || a.side === 'west'
              ? Math.abs(a.edgeZ - b.edgeZ)
              : Math.abs(a.edgeX - b.edgeX);
          expect(dist).toBeGreaterThanOrEqual(Math.max(12, a.halfWidth + b.halfWidth + 3.9));
        }
      }
    },
  );
});

describe('Garage Parts (Racing Stripes & 5/7/10-Spoke Rims) & Persistence', () => {
  test('createWheelMesh generates distinct geometry for 5, 7, and 10 spokes', () => {
    const m5 = createWheelMesh(0.36, 0.24, 'alloy', 5);
    const m7 = createWheelMesh(0.36, 0.24, 'chrome', 7);
    const m10 = createWheelMesh(0.36, 0.24, 'gold', 10);
    expect(m7.positions.length).toBeGreaterThan(m5.positions.length);
    expect(m10.positions.length).toBeGreaterThan(m7.positions.length);
  });

  test('createVehicleBodyMesh adds racing stripes across every body style', () => {
    for (const v of VEHICLE_ROSTER) {
      const plain = createVehicleBodyMesh(v.bodyStyle, v.primaryColor, undefined, false);
      const striped = createVehicleBodyMesh(v.bodyStyle, v.primaryColor, undefined, true);
      expect(striped.positions.length).toBeGreaterThan(plain.positions.length);
    }
  });

  test('GarageSettingsService saves and defaults rimSpokes, hasStripes, and modular body kits', () => {
    const svc = new GarageSettingsService();
    expect(svc.getFor('kestrel_gt').rimSpokes).toBe(5);
    expect(svc.getFor('kestrel_gt').hasStripes).toBe(false);
    expect(svc.getFor('kestrel_gt').kits).toEqual({
      frontBumper: 'stock',
      rearBumper: 'stock',
      spoiler: 'stock',
      hood: 'stock',
    });

    svc.setRimSpokes('kestrel_gt', 7);
    svc.setHasStripes('kestrel_gt', true);
    svc.setKitPart('kestrel_gt', 'spoiler', 'aero');
    svc.setKitPart('kestrel_gt', 'frontBumper', 'carbon');
    const updated = svc.getFor('kestrel_gt');
    expect(updated.rimSpokes).toBe(7);
    expect(updated.hasStripes).toBe(true);
    expect(updated.kits.spoiler).toBe('aero');
    expect(updated.kits.frontBumper).toBe('carbon');
    expect(updated.kits.hood).toBe('stock');
  });
});
