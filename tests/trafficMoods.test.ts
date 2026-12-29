import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { ActiveComponent, KinematicBodyComponent, RouteFollowerComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import type { CityRoadGraph, CityRoadNode } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { DRIVER_MOODS, dealMoods, driverMood, makeWayInMood, profileInMood, USUAL_MOOD } from '@metro/sim/game/content/driverMoods';
import { difficultyLevel } from '@metro/sim/game/content/difficulty';
import { getLevel } from '@metro/sim/game/content/levels';
import { resolvePopulation } from '@metro/sim/game/content/population';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { trafficProfile } from '@metro/sim/game/content/trafficProfiles';
import { trafficWays } from '@metro/sim/game/oneWay';
import { signalLight } from '@metro/sim/game/trafficRules';
import { approachOf } from '@metro/sim/game/junctions';
import { TownTrips } from '@metro/sim/game/townTrips';
import { VEHICLE_CATALOG } from '@metro/sim/game/vehicles';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
const PROFILES = ['default', 'pickup', 'truck', 'bus'];

describe('moods', () => {
  test('together they leave the streets as quick and as full as they were', () => {
    const shares = DRIVER_MOODS.reduce((sum, m) => sum + m.share, 0);
    const mean = (of: 'pace' | 'braking' | 'patience' | 'notices' | 'roomM') => DRIVER_MOODS.reduce((sum, m) => sum + m.share * m[of], 0) / shares;
    for (const of of ['pace', 'braking', 'patience', 'notices'] as const) expect(mean(of)).toBeCloseTo(1, 2);
    expect(mean('roomM')).toBeCloseTo(0, 2);
    expect(DRIVER_MOODS.reduce((sum, m) => sum + m.share * m.startsLateSec, 0) / shares).toBeLessThan(0.2);
  });

  test('the usual one changes nothing', () => {
    const { pace, braking, roomM, patience, notices, startsLateSec } = USUAL_MOOD;
    expect([pace, braking, roomM, patience, notices, startsLateSec]).toEqual([1, 1, 0, 1, 1, 0]);
    for (const id of PROFILES) expect(profileInMood(trafficProfile(id), USUAL_MOOD)).toBe(trafficProfile(id));
  });

  test('in no mood does anyone stop with their nose in the car in front', () => {
    const longest = (id: string) => Math.max(...VEHICLE_CATALOG.filter((v) => (v.trafficProfile ?? 'default') === id && v.id.startsWith('traffic_')).map((v) => v.halfLength));
    for (const id of PROFILES) for (const mood of DRIVER_MOODS) {
      const room = profileInMood(trafficProfile(id), mood).gap.queueM - 2 * longest(id);
      expect(room).toBeGreaterThan(Math.min(0.8, trafficProfile(id).gap.queueM - 2 * longest(id) - 0.7));
      expect(room).toBeGreaterThan(0);
    }
  });

  test('they are dealt by their shares, the same way every time, and no car becomes another', () => {
    const dealt = dealMoods(40, createRng(5));
    expect(dealt).toHaveLength(40);
    expect(dealMoods(40, createRng(5))).toEqual(dealt);
    const shares = DRIVER_MOODS.reduce((sum, m) => sum + m.share, 0);
    for (const mood of DRIVER_MOODS) expect(Math.abs(dealt.filter((m) => m === mood).length - (40 * mood.share) / shares)).toBeLessThanOrEqual(1);
    const { traffic } = resolvePopulation(getLevel('midtown'), GAME_CONTENT);
    expect(new Set(traffic.map((t) => t.mood.id)).size).toBe(DRIVER_MOODS.length);
    const [calm, hurried] = ['calm', 'hurried'].map((id) => traffic.find((t) => t.mood.id === id)!);
    expect(calm.cruiseSpeedMs / (calm.spec.cruiseSpeedMs ?? calm.profile.speed.cruiseMs)).toBeCloseTo(driverMood('calm').pace, 5);
    expect(hurried.profile.honk.patience).toBeLessThan(trafficProfile(hurried.spec.trafficProfile).honk.patience);
  });

  test('someone distracted makes way later than the difficulty says', () => {
    const { makeWay } = difficultyLevel('normal');
    expect(makeWayInMood(makeWay, USUAL_MOOD)).toBe(makeWay);
    expect(makeWayInMood(makeWay, driverMood('distracted')).honkM).toBeLessThan(makeWay.honkM);
  });
});

/** Junctions in a row along x, 100 m apart, with a one-way link back from the last to the first. */
function row(): CityRoadGraph {
  const out = [[1, 3], [0, 2], [1, 3], [0]];
  const near = [[1, 3], [0, 2], [1, 3], [2, 0]];
  return { nodes: out.map((trafficOut, id) => ({ id, x: id * 100, z: 0, neighbors: near[id], trafficOut }) as CityRoadNode) } as CityRoadGraph;
}

describe('the places people drive to', () => {
  test('how far it is goes by the way traffic may drive, and is worked out a little at a time', () => {
    const graph = row();
    graph.nodes[0].neighbors = [1, 3, 2];
    graph.nodes[0].trafficOut = [1];
    const trips = new TownTrips(graph, [], { places: 1, exits: 0, perStep: 2 });
    expect(trips.places).toEqual([0]);
    trips.step();
    expect(trips.open).toBe(0);
    for (let i = 0; i < 5; i++) trips.step();
    expect(trips.open).toBe(1);
    // From 2 back over 1 (200 m) or on over 3 (100 + 300).
    expect([0, 1, 2, 3].map((n) => trips.from(n, 0))).toEqual([0, 100, 200, 300]);
    expect(trips.via(2, 3, 0)).toBe(400);
  });
});

for (const id of ['midtown', 'chicago']) {
  describe(`traffic in ${id}`, () => {
    const sim = new Simulation({ level: getLevel(id), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const { nodes } = sim.city.roadGraph;

    test('has places all over the city, and every one can be reached from nearly everywhere', () => {
      const { places: inTown, exits } = STREET_RULES.trips;
      const trips = new TownTrips(sim.city.roadGraph, nodes.filter((n) => n.neighbors.length === 1).map((n) => n.id), { ...STREET_RULES.trips, perStep: 1e9 });
      trips.step();
      expect(trips.places).toHaveLength(inTown + exits);
      expect(trips.open).toBe(inTown + exits);
      const streets = nodes.filter((n) => n.trafficOut!.length > 0);
      trips.places.slice(0, inTown).forEach((_, k) => {
        expect(streets.filter((n) => trips.from(n.id, k) === Infinity).length / streets.length).toBeLessThan(0.05);
      });
      const { x, z } = nodes[trips.places[0]];
      expect(Math.max(...trips.places.map((p) => Math.hypot(nodes[p].x - x, nodes[p].z - z)))).toBeGreaterThan(1500);
    });

    test('drives to many different places, takes about the shortest way on and does not circle', () => {
      sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
      const trips = new TownTrips(sim.city.roadGraph, [], { ...STREET_RULES.trips, perStep: 1e9 });
      trips.step();
      const driven = new Map<number, { road: string; past: string[]; trip: number }>();
      let roads = 0;
      let again = 0;
      let short = 0;
      let detours = 0;
      const going = new Set<number>();
      for (let i = 0; i < 30 / DT; i++) {
        sim.step(DT);
        for (const car of sim.ecs.query(TrafficBrainComponent, RouteFollowerComponent, KinematicBodyComponent, ActiveComponent)) {
          const { prevNodeId: before, currentNodeId: from, targetNodeId: to } = sim.ecs.requireComponent(car, RouteFollowerComponent);
          const { trip } = sim.ecs.requireComponent(car, TrafficBrainComponent);
          const road = `${from}>${to}`;
          let d = driven.get(car);
          if (!d) driven.set(car, (d = { road, past: [], trip }));
          if (d.road === road) continue;
          d.road = road;
          roads++;
          // The turn after a new place is given was picked for the old one.
          const same = d.trip === trip;
          d.trip = trip;
          if (d.past.includes(road)) again++;
          d.past.push(road);
          if (!same || trip < 0 || trip >= STREET_RULES.trips.places || i < 10 / DT || trafficWays(nodes[from]).length < 3) continue;
          going.add(trip);
          const shortest = Math.min(...trafficWays(nodes[from]).filter((n) => n !== before).map((n) => trips.via(from, n, trip)));
          if (trips.via(from, to, trip) - shortest < 30) short++;
          else detours++;
        }
      }
      expect(going.size).toBeGreaterThan(8);
      expect(short / (short + detours)).toBeGreaterThan(0.75);
      expect(again / roads).toBeLessThan(0.02);
    }, 20_000);
  });
}

test('at a green light someone distracted starts later than the others', () => {
  const sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  const graph = sim.city.roadGraph;
  const cars = sim.ecs.query(TrafficBrainComponent, RouteFollowerComponent, KinematicBodyComponent);
  // Every second driver, whatever they drive.
  const isLate = (k: number) => k % 2 === 0;
  cars.forEach((car, k) => Object.assign(sim.ecs.requireComponent(car, TrafficBrainComponent), { mood: isLate(k) ? driverMood('distracted') : USUAL_MOOD }));
  const starts = { late: [] as number[], usual: [] as number[] };
  const waits = new Map<number, number>();
  sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
  for (let i = 0; i < 28 / DT; i++) {
    sim.step(DT);
    cars.forEach((car, k) => {
      const route = sim.ecs.requireComponent(car, RouteFollowerComponent);
      const { body } = sim.ecs.requireComponent(car, KinematicBodyComponent);
      const approach = approachOf(graph, route.currentNodeId, route.targetNodeId);
      const speed = Math.hypot(body.velocity.x, body.velocity.z);
      if (!approach || Math.hypot(approach.node.x - body.position.x, approach.node.z - body.position.z) > approach.stopM + 5) waits.delete(car);
      else if (signalLight(approach.node, approach.from, i * DT) !== 'green') {
        if (speed < 0.1) waits.set(car, 0);
      } else if (waits.has(car)) {
        waits.set(car, waits.get(car)! + DT);
        if (speed > 1.5) {
          starts[isLate(k) ? 'late' : 'usual'].push(waits.get(car)!);
          waits.delete(car);
        }
      }
    });
  }
  const middle = (list: number[]) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];
  expect(Math.min(starts.late.length, starts.usual.length)).toBeGreaterThan(4);
  expect(middle(starts.late) - middle(starts.usual)).toBeGreaterThan(0.6);
}, 20_000);
