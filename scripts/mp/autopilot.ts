import type { DriveInputs } from '@metro/sim/engine/input/types';
import type { CityRoadGraph } from '@metro/sim/game/cityBake';
import { planRoadRoute, RoutePoint } from '@metro/sim/game/roadRoute';

/** Within this many metres a corner counts as reached. */
const WAYPOINT_RADIUS_M = 11;
/** Slow to this speed before a corner that turns more than ~35°, or the car runs wide into the kerb. */
const CORNER_SPEED_MS = 11;
const CORNER_BRAKING_M = 45;
/** Bots keep to about 100 km/h: faster, they wreck themselves on the first lamp post. */
const CRUISE_SPEED_MS = 28;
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
  maxSpeedMs = Infinity,
): DriveInputs {
  const dx = target.x - x;
  const dz = target.z - z;
  const len = Math.hypot(dx, dz) || 1;
  // Signed angle from the nose to the target, positive to the left.
  const cross = forwardZ * (dx / len) - forwardX * (dz / len);
  const dot = forwardX * (dx / len) + forwardZ * (dz / len);
  const angle = Math.atan2(cross, dot);
  const sharp = Math.abs(angle) > 0.7;
  const tooFast = speedMs > maxSpeedMs;
  return {
    throttle: tooFast ? 0 : sharp ? 0.35 : 0.8,
    brake: tooFast || (sharp && speedMs > 14) ? 0.6 : 0,
    steer: Math.max(-1, Math.min(1, angle * 2.2)),
    handbrake: false,
  };
}

/**
 * Drives a car round the city's roads: to `goal` when given one (the next
 * race checkpoint), otherwise to random junctions one after another, always
 * along the road route. Reports when the car is stuck so its owner can put it
 * back on the road.
 */
export class RoadWanderer {
  private route: RoutePoint[] = [];
  private routeIndex = 0;
  private stuckFor = 0;
  private goal: RoutePoint | null = null;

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
    goal: RoutePoint | null = null,
  ): { inputs: DriveInputs; stuck: boolean; waypoint: RoutePoint; after: RoutePoint | null } {
    if (goal && (!this.goal || Math.hypot(goal.x - this.goal.x, goal.z - this.goal.z) > 1)) {
      this.goal = { x: goal.x, z: goal.z };
      this.route = planRoadRoute(this.graph, x, z, goal.x, goal.z);
      this.routeIndex = 0;
    } else if (!goal && this.goal) {
      this.goal = null;
      this.route = [];
    }
    if (this.routeIndex >= this.route.length) this.pickDestination(x, z);
    let wp = this.route[this.routeIndex];
    // Reached sooner the faster the car comes at it, so the turn starts in time.
    const reachedWithin = Math.max(WAYPOINT_RADIUS_M, Math.abs(speedMs) * 0.75);
    while (wp && Math.hypot(wp.x - x, wp.z - z) < reachedWithin) {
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
      this.goal = null;
    }
    // A sharp corner coming up at the waypoint: brake for it in time.
    let maxSpeed = CRUISE_SPEED_MS;
    const next = this.route[this.routeIndex + 1];
    if (next && Math.hypot(wp.x - x, wp.z - z) < CORNER_BRAKING_M) {
      const inA = Math.atan2(wp.z - z, wp.x - x);
      const outA = Math.atan2(next.z - wp.z, next.x - wp.x);
      const turn = Math.abs(Math.atan2(Math.sin(outA - inA), Math.cos(outA - inA)));
      if (turn > 0.6) maxSpeed = CORNER_SPEED_MS;
    }
    return { inputs: steerTowards(x, z, forwardX, forwardZ, speedMs, wp, maxSpeed), stuck, waypoint: wp, after: next ?? null };
  }

  private pickDestination(x: number, z: number): void {
    if (this.goal) {
      // Past the last corner: head straight for the goal itself.
      this.route = [this.goal];
      this.routeIndex = 0;
      return;
    }
    const open = this.graph.nodes.filter((n) => n.neighbors.length > 0);
    const goal = open[Math.floor(this.random() * open.length)] ?? { x, z };
    this.route = planRoadRoute(this.graph, x, z, goal.x, goal.z);
    this.routeIndex = 0;
  }
}
