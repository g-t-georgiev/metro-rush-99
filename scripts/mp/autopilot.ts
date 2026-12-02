import type { DriveInputs } from '../../src/engine/input/types';
import type { CityRoadGraph } from '../../src/game/cityBake';
import { planRoadRoute, RoutePoint } from '../../src/game/roadRoute';

/** Within this many metres a corner counts as reached. */
const WAYPOINT_RADIUS_M = 9;
/** Below this speed for this long the car is stuck (in a wall, on its roof). */
const STUCK_SPEED_MS = 1.2;
const STUCK_AFTER_SEC = 2.5;

/**
 * Throttle, brake and steering that point a car at a target on the ground.
 * `forwardX/Z` is the car's nose direction; `steer` > 0 turns left, as the
 * player's controls do.
 */
export function steerTowards(
  x: number,
  z: number,
  forwardX: number,
  forwardZ: number,
  speedMs: number,
  target: RoutePoint,
): DriveInputs {
  const dx = target.x - x;
  const dz = target.z - z;
  const len = Math.hypot(dx, dz) || 1;
  // Signed angle from the nose to the target, positive to the left.
  const cross = forwardZ * (dx / len) - forwardX * (dz / len);
  const dot = forwardX * (dx / len) + forwardZ * (dz / len);
  const angle = Math.atan2(cross, dot);
  const sharp = Math.abs(angle) > 0.7;
  return {
    throttle: sharp ? 0.35 : 0.8,
    brake: sharp && speedMs > 14 ? 0.6 : 0,
    steer: Math.max(-1, Math.min(1, angle * 2.2)),
    handbrake: false,
  };
}

/**
 * Drives a car round the city's roads: picks a random junction, follows the
 * road route to it, then picks another. Reports when the car is stuck so its
 * owner can put it back on the road.
 */
export class RoadWanderer {
  private route: RoutePoint[] = [];
  private routeIndex = 0;
  private stuckFor = 0;

  constructor(
    private readonly graph: CityRoadGraph,
    /** 0..1; seeded per bot so runs repeat. */
    private readonly random: () => number,
  ) {}

  /** The next inputs, and whether the car has been stuck long enough to reset. */
  public update(
    x: number,
    z: number,
    forwardX: number,
    forwardZ: number,
    speedMs: number,
    dt: number,
  ): { inputs: DriveInputs; stuck: boolean } {
    if (this.routeIndex >= this.route.length) this.pickDestination(x, z);
    let wp = this.route[this.routeIndex];
    while (wp && Math.hypot(wp.x - x, wp.z - z) < WAYPOINT_RADIUS_M) {
      wp = this.route[++this.routeIndex];
    }
    if (!wp) {
      this.pickDestination(x, z);
      wp = this.route[0];
    }

    this.stuckFor = Math.abs(speedMs) < STUCK_SPEED_MS ? this.stuckFor + dt : 0;
    const stuck = this.stuckFor >= STUCK_AFTER_SEC;
    if (stuck) {
      this.stuckFor = 0;
      this.route = [];
      this.routeIndex = 0;
    }
    return { inputs: steerTowards(x, z, forwardX, forwardZ, speedMs, wp), stuck };
  }

  private pickDestination(x: number, z: number): void {
    const open = this.graph.nodes.filter((n) => n.neighbors.length > 0);
    const goal = open[Math.floor(this.random() * open.length)] ?? { x, z };
    this.route = planRoadRoute(this.graph, x, z, goal.x, goal.z);
    this.routeIndex = 0;
  }
}
