import type { SpatialHashGrid } from '@metro/sim/engine/physics';
import type { CityRoadGraph } from '@metro/sim/game/cityBake';
import type { MissionManager } from '@metro/sim/game/missions';
import { type RaceCourse, raceCourse, type RaceGate } from '@metro/sim/game/raceGates';
import { edgesNear } from '@metro/sim/game/roadNetwork';

/** A gate to put up: where its middle is, the way through it and how far off its posts stand. */
export interface GateMark {
  x: number;
  z: number;
  yawRad: number;
  halfWidthM: number;
  look: 'next' | 'after' | 'finish';
}

/** Posts stand this far onto the sidewalk. */
const ON_SIDEWALK_M = 2;
/** Roads higher than this at both ends pass over the checkpoint. */
const OVERHEAD_M = 3;
/** Lower than this nothing hides a post. */
const WALL_M = 4;
const POST_ROOM_M = 0.3;
/** A gate is never drawn in to less than this share of its width. */
const NARROWEST = 0.5;
/** Where there is no road, half a gate. */
const OFF_ROAD_HALF_M = 7;

/** How far from its middle a gate's posts clear the road, wider where it stands across a corner. */
export function gateHalfWidth(gate: Readonly<RaceGate>, graph: CityRoadGraph, widestCorner: number): number {
  let half = 0;
  let along = 0;
  for (const e of edgesNear(graph.nodes, graph.edges ?? [], gate.x, gate.z)) {
    const [a, b] = [graph.nodes[e.a], graph.nodes[e.b]];
    if (Math.min(a.y ?? 0, b.y ?? 0) > OVERHEAD_M) continue;
    half = Math.max(half, e.halfWidth + ON_SIDEWALK_M);
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len > 0) along = Math.max(along, Math.abs(((b.x - a.x) * gate.nx + (b.z - a.z) * gate.nz) / len));
  }
  if (half === 0) return gate.reachM > 0 ? gate.reachM + gate.radius : OFF_ROAD_HALF_M;
  return half * Math.min(widestCorner, 1 / Math.max(along, 0.5));
}

/** The gates standing in the world now: the one to pass and the one after it. */
export class RaceGateMarks {
  private readonly widths = new WeakMap<RaceGate, number>();
  /** The way through a stop that is no race gate, worked out once from where the player was. */
  private loose: { x: number; z: number; gate: RaceGate } | null = null;

  constructor(
    private readonly graph: CityRoadGraph,
    private readonly widestCorner: number,
    /** Whether a post at (x, z) would stand in a building. */
    private readonly walledAt: (x: number, z: number) => boolean = () => false,
  ) {}

  public update(missions: MissionManager, player: Readonly<{ x: number; z: number }>, streetFinish: Readonly<{ x: number; z: number }> | null): GateMark[] {
    const { target } = missions;
    if (!target) return streetFinish ? [this.mark(this.gateTo(streetFinish, player), 'finish')] : [];
    const { course, gateProgress } = missions;
    const next = course.gates[gateProgress.checkpointIndex];
    // A stop of a mission that has no order of gates.
    if (!next || next.x !== target.x || next.z !== target.z) return [this.mark(this.gateTo(target, player), 'next')];
    const after = gateAfter(course, gateProgress);
    return after ? [this.mark(next, 'next'), this.mark(after.gate, after.last ? 'finish' : 'after')] : [this.mark(next, 'finish')];
  }

  private gateTo(stop: Readonly<{ x: number; z: number }>, player: Readonly<{ x: number; z: number }>): RaceGate {
    if (this.loose?.x !== stop.x || this.loose.z !== stop.z) {
      const spawn = { x: player.x, z: player.z, yawRad: Math.atan2(player.x - stop.x, player.z - stop.z) };
      const [gate] = raceCourse({ kind: 'checkpoint', spawn, checkpoints: [{ x: stop.x, z: stop.z, radius: 1 }] }, this.graph).gates;
      this.loose = { x: stop.x, z: stop.z, gate };
    }
    return this.loose.gate;
  }

  /** As wide as the road wants it, less where a post would stand in a building. */
  private clearHalfWidth(gate: RaceGate): number {
    const wanted = gateHalfWidth(gate, this.graph, this.widestCorner);
    for (let half = wanted; half > wanted * NARROWEST; half -= 0.5) {
      const [ax, az] = [-gate.nz * half, gate.nx * half];
      if (!this.walledAt(gate.x + ax, gate.z + az) && !this.walledAt(gate.x - ax, gate.z - az)) return half;
    }
    return wanted;
  }

  private mark(gate: RaceGate, look: GateMark['look']): GateMark {
    let halfWidthM = this.widths.get(gate);
    if (halfWidthM === undefined) this.widths.set(gate, (halfWidthM = this.clearHalfWidth(gate)));
    return { x: gate.x, z: gate.z, yawRad: Math.atan2(-gate.nx, -gate.nz), halfWidthM, look };
  }
}

/** Whether (x, z) is inside something as tall as a house. */
export function walledAt(grid: SpatialHashGrid, x: number, z: number): boolean {
  return grid.queryRadius(x, z, 0.5, []).some((c) => {
    if (c.kind !== 'box' || c.max.y - c.min.y < WALL_M || c.min.y > WALL_M) return false;
    const { turn } = c;
    const [dx, dz] = turn ? [x - turn.cx, z - turn.cz] : [0, 0];
    const px = turn ? turn.cx + dx * turn.cos - dz * turn.sin : x;
    const pz = turn ? turn.cz + dx * turn.sin + dz * turn.cos : z;
    return px > c.min.x - POST_ROOM_M && px < c.max.x + POST_ROOM_M && pz > c.min.z - POST_ROOM_M && pz < c.max.z + POST_ROOM_M;
  });
}

/** The gate to come once the next one is passed; null when that is the finish. */
function gateAfter(course: RaceCourse, at: Readonly<{ checkpointIndex: number; lap: number }>): { gate: RaceGate; last: boolean } | null {
  const count = course.gates.length;
  const onLastLap = at.lap >= course.laps;
  const i = at.checkpointIndex + 1;
  if (i >= count && onLastLap) return null;
  // With a single gate the one after is the same.
  if (i >= count && count === 1) return null;
  return { gate: course.gates[i % count], last: i === count - 1 && onLastLap };
}
