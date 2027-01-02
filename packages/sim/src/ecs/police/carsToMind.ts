import type { ECSWorld, EntityId } from '@metro/shared';
import { flatLength } from '../../engine/math';
import type { AgentPhysicsBody } from '../../engine/physics';
import type { TrafficObstacle } from '../../game/trafficRules';
import { PoliceBrainComponent } from '../components';
import type { CarAbout } from '../lookAhead';
import type { PoliceState } from './policeState';

/** One slower than this stands, and gives way to nobody, m/s. */
const STANDS_MS = 1;

/** The cars a chasing cop has to mind, and how they move: all ahead of it but the cops further from the player than it is, who give way. Never the player's. */
export class CarsToMind {
  private readonly cars: CarAbout[] = [];
  private readonly givesWay = new Set<TrafficObstacle>();

  constructor(private readonly state: PoliceState) {}

  /** Those it could meet on its next `lookM` metres at `speedMs`. */
  public around(world: ECSWorld, id: EntityId, body: Readonly<AgentPhysicsBody>, lookM: number, speedMs: number): readonly CarAbout[] {
    const { obstacleOf, step: { cops, player } } = this.state;
    const { x, y, z } = body.position;
    const ownM = flatLength(player.position.x - x, player.position.z - z);
    this.givesWay.clear();
    for (const cop of cops) {
      const o = obstacleOf.get(cop);
      if (!o || cop === id) continue;
      const p = world.requireComponent(cop, PoliceBrainComponent);
      if (p.chasing && !p.wrecked && (o.speedMs ?? 0) > STANDS_MS && flatLength(player.position.x - o.x, player.position.z - o.z) > ownM) this.givesWay.add(o);
    }
    const own = obstacleOf.get(id);
    const [fx, fz] = [-Math.sin(body.headingRad), -Math.cos(body.headingRad)];
    this.cars.length = 0;
    for (const o of this.state.carsAbout(body)) {
      if (o === own) continue;
      const [dx, dz] = [o.x - x, o.z - z];
      const ms = o.speedMs ?? 0;
      const reach = lookM + ms * (lookM / speedMs) + 6;
      // Whoever is behind minds us, not we them.
      if (Math.abs(dx) > reach || Math.abs(dz) > reach || dx * fx + dz * fz < 0 || this.givesWay.has(o)) continue;
      this.cars.push({ x: o.x, y: o.y ?? y, z: o.z, headingRad: o.headingRad, halfWidth: o.halfWidth ?? 1, halfLength: o.halfLength ?? 2.2, vx: -Math.sin(o.headingRad) * ms, vz: -Math.cos(o.headingRad) * ms });
    }
    return this.cars;
  }
}
