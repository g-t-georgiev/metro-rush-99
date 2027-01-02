import { ECSWorld } from '@metro/shared';
import { AgentLocomotionSystem } from '@metro/sim/ecs/agentSystems';
import { ActiveComponent, KinematicBodyComponent, PlayerVehicleComponent, PoliceBrainComponent, RouteFollowerComponent, SteeringComponent } from '@metro/sim/ecs/components';
import { PolicePursuitSystem } from '@metro/sim/ecs/police/policePursuitSystem';
import { CityResource } from '@metro/sim/ecs/resources';
import { vec3 } from '@metro/sim/engine/math';
import { AgentPhysicsBody, RaycastVehicle, SpatialHashGrid } from '@metro/sim/engine/physics';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import type { CityRoadEdge } from '@metro/sim/game/roadNetwork';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import type { CityWorld } from '../src/game/cityBuilder';
import { CHASING } from './policeJobs';

/*
 * Cops and a player on a square grid of streets, for tests of who does what in a chase.
 */

export const DT = 1 / 60;

/** A square grid of streets, 100 m apart, with (0, 0) in the middle. */
const SIZE = 15;
const HALF = (SIZE - 1) / 2;
export const nodes: CityRoadNode[] = [];
export const edges: CityRoadEdge[] = [];
for (let r = 0; r < SIZE; r++) {
  for (let c = 0; c < SIZE; c++) {
    const id = r * SIZE + c;
    const neighbors = [c > 0 && id - 1, c < SIZE - 1 && id + 1, r > 0 && id - SIZE, r < SIZE - 1 && id + SIZE].filter((n) => n !== false);
    nodes.push({ id, x: (c - HALF) * 100, z: (r - HALF) * 100, neighbors });
    for (const b of neighbors) if (b > id) edges.push({ a: id, b, halfWidth: 7, path: false });
  }
}
export const nodeAt = (x: number, z: number) => nodes.find((n) => n.x === x && n.z === z)!;

/** A player who drives up the street x = 0, toward -z, from z = 340, with one cop right behind them. */
export function setup() {
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build([]);
  const city = { spatialGrid, roadGraph: { nodes, edges } } as unknown as CityWorld;
  world.setResource(CityResource, new CityResource(city));
  const player = new RaycastVehicle(0, 0.7, 340, 0);
  player.applyArchetype(getVehicleArchetype('kestrel_gt'));
  world.addComponent(world.createEntity(), PlayerVehicleComponent, new PlayerVehicleComponent(player));
  const police = new PolicePursuitSystem();
  police.density = 1;
  world.addFixedSystem(police).addFixedSystem(new AgentLocomotionSystem());
  const addCop = (x: number, z: number, headingRad = 0) => {
    const body: AgentPhysicsBody = { position: vec3.create(x, 0.7, z), velocity: vec3.create(), mass: 1400, radius: 1.7, stunTimer: 0, headingRad };
    const id = world.createEntity();
    const brain = Object.assign(new PoliceBrainComponent(), CHASING, { heatTimer: 10 });
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(body, null))
      .addComponent(id, SteeringComponent, new SteeringComponent())
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(0, 1))
      .addComponent(id, PoliceBrainComponent, brain);
    return { id, body, brain };
  };
  const reports: string[] = [];
  const report = police.control.report.bind(police.control);
  police.control.report = (...args) => {
    reports.push(args[1]);
    report(...args);
  };
  const drive = (sec: number, [vx, vz]: readonly [number, number], each?: () => void) => {
    vec3.set(player.velocity, vx, 0, vz);
    for (let i = 0; i < sec / DT; i++) {
      player.position.x += vx * DT;
      player.position.z += vz * DT;
      world.stepFixed(DT, i * DT);
      each?.();
    }
  };
  return { world, city, player, police, addCop, drive, reports };
}
