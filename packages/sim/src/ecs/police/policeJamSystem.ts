import { type ECSWorld, System, type SystemContext } from '@metro/shared';
import { flatLength } from '../../engine/math';
import { roadUnder } from '../../game/policeTactics';
import { edgesNear, roadEdgeKey } from '../../game/roadNetwork';
import { DEFAULT_RIDE_M } from '../aiSystems';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, RouteFollowerComponent, TrafficBrainComponent } from '../components';
import { CityResource } from '../resources';
import type { PoliceState } from './policeState';

/** Slower than this a car stands, m/s. */
const STANDS_MS = 1;

/**
 * Keeps track of the roads round the chase that are hard to get through: a queue
 * of cars, a wreck, a cop who is stuck, a roadblock. Cops on the chase count such
 * a road as longer when they plan their way (`PoliceDriving`), so they go round
 * it where that is not much further.
 */
export class PoliceJamSystem extends System {
  public readonly name = 'PoliceJamSystem';
  private waitSec = 0;

  constructor(private readonly state: PoliceState) {
    super();
  }

  public update(world: ECSWorld, { dt }: SystemContext): void {
    const { state: s } = this;
    if (!s.anyChasing) {
      if (s.tolls.size > 0) s.tolls = new Map();
      this.waitSec = 0;
      return;
    }
    this.waitSec -= dt;
    if (this.waitSec > 0) return;
    this.waitSec = s.tuning.jams.everySec;
    s.tolls = this.look(world);
  }

  private look(world: ECSWorld): Map<number, number> {
    const { player, cops } = this.state.step;
    const { carM, fromCars, mostM, rangeM, wreckM, blockM } = this.state.tuning.jams;
    const tolls = new Map<number, number>();
    const add = (key: number, m: number): void => {
      if (m > 0) tolls.set(key, Math.min(mostM, (tolls.get(key) ?? 0) + m));
    };
    const queues = new Map<number, number>();
    for (const id of world.query(TrafficBrainComponent, RouteFollowerComponent, KinematicBodyComponent)) {
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      const { position, velocity } = world.requireComponent(id, KinematicBodyComponent).body;
      if (flatLength(velocity.x, velocity.z) > STANDS_MS || flatLength(position.x - player.position.x, position.z - player.position.z) > rangeM) continue;
      const { currentNodeId, targetNodeId } = world.requireComponent(id, RouteFollowerComponent);
      const key = roadEdgeKey(currentNodeId, targetNodeId);
      queues.set(key, (queues.get(key) ?? 0) + 1);
    }
    for (const [key, cars] of queues) if (cars >= fromCars) add(key, cars * carM);

    for (const id of cops) {
      const { wrecked, outSec } = world.requireComponent(id, PoliceBrainComponent);
      if ((!wrecked && outSec <= 0) || !world.requireComponent(id, ActiveComponent).active) continue;
      const { position: { x, y, z }, headingRad } = world.requireComponent(id, KinematicBodyComponent).body;
      const key = this.roadAt(world, x, y - DEFAULT_RIDE_M, z, -Math.sin(headingRad), -Math.cos(headingRad));
      if (key !== null) add(key, wreckM);
    }
    const site = this.state.roadblock?.site;
    const blocked = site && this.roadAt(world, site.x, site.y ?? 0, site.z, site.dirX, site.dirZ);
    if (typeof blocked === 'number') add(blocked, blockM);
    return tolls;
  }

  /** The road somebody stands on, along the way they face or across it. */
  private roadAt(world: ECSWorld, x: number, y: number, z: number, dirX: number, dirZ: number): number | null {
    const { nodes, edges } = world.requireResource(CityResource).city.roadGraph;
    if (!edges) return null;
    const near = { nodes, edges: edgesNear(nodes, edges, x, z) };
    const road = roadUnder(near, x, y, z, dirX, dirZ) ?? roadUnder(near, x, y, z, -dirZ, dirX);
    return road && roadEdgeKey(road.from.id, road.to.id);
  }
}
