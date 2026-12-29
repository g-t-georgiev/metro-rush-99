import type { SpatialHashGrid } from '@metro/sim/engine/physics';
import type { CityRoadGraph } from '@metro/sim/game/cityBake';
import type { MissionDefinition, MissionManager } from '@metro/sim/game/missions';
import { type RaceCourse, raceCourse, type RaceGate } from '@metro/sim/game/raceGates';
import { edgesNear } from '@metro/sim/game/roadNetwork';

type Stop = Readonly<{ x: number; z: number }>;

/** A gate to put up: where its middle is, the way through it and how far off its posts stand. */
export interface GateMark {
  x: number;
  z: number;
  yawRad: number;
  halfWidthM: number;
  look: GateMarkLook;
}

export type GateMarkLook = 'next' | 'after' | 'finish' | 'bonus' | 'pit' | 'slalom' | 'slalomAfter';

/** How many gates may stand at once in an event: the next and the one after it, or all that are left where any order goes; its pits; and two of its slalom. */
export const mostMarks = (m: MissionDefinition): number => (m.anyOrder ? m.checkpoints.length : 2) + (m.pits?.length ?? 0) + (m.slalom ? 2 : 0);

/** Posts stand this far onto the sidewalk. */
const ON_SIDEWALK_M = 2;
/** Roads higher than this at both ends pass over the checkpoint. */
const OVERHEAD_M = 3;
/** Lower than this nothing hides a post. */
const WALL_M = 4;
const POST_ROOM_M = 0.3;
/** A gate is never drawn in to less than this share of its width. */
const NARROWEST = 0.5;
/** Nearer than this a gate no longer turns to face the player. */
const TURNS_BEYOND_M = 90;
/** Where there is no road, half a gate. */
const OFF_ROAD_HALF_M = 7;

/** The roads a gate stands on: the way each runs and half its width. */
function roadsThrough(gate: Stop, { nodes, edges = [] }: CityRoadGraph): { x: number; z: number; halfWidthM: number }[] {
  return edgesNear(nodes, edges, gate.x, gate.z).flatMap((e) => {
    const [a, b] = [nodes[e.a], nodes[e.b]];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (Math.min(a.y ?? 0, b.y ?? 0) > OVERHEAD_M || len === 0) return [];
    return [{ x: (b.x - a.x) / len, z: (b.z - a.z) / len, halfWidthM: e.halfWidth }];
  });
}

/** How far from its middle a gate's posts clear the road, wider where it stands across a corner. */
export function gateHalfWidth(gate: Readonly<RaceGate>, graph: CityRoadGraph, widestCorner: number): number {
  let half = 0;
  let along = 0;
  for (const road of roadsThrough(gate, graph)) {
    half = Math.max(half, road.halfWidthM + ON_SIDEWALK_M);
    along = Math.max(along, Math.abs(road.x * gate.nx + road.z * gate.nz));
  }
  if (half === 0) return gate.reachM > 0 ? gate.reachM + gate.radius : OFF_ROAD_HALF_M;
  return half * Math.min(widestCorner, 1 / Math.max(along, 0.5));
}

/** The gates standing in the world now: the one to pass and the one after it. */
export class RaceGateMarks {
  private readonly widths = new WeakMap<RaceGate, number>();
  /** Where any order goes: each gate across each of its roads, and as it stands now. */
  private readonly ways = new WeakMap<RaceGate, RaceGate[]>();
  private readonly faced = new WeakMap<RaceGate, GateMark>();
  /** The way through a stop that is no race gate, worked out once from where the player was. */
  private loose: { x: number; z: number; gate: RaceGate } | null = null;

  constructor(
    private readonly graph: CityRoadGraph,
    private readonly widestCorner: number,
    /** Whether a post at (x, z) would stand in a building. */
    private readonly walledAt: (x: number, z: number) => boolean = () => false,
  ) {}

  public update(missions: MissionManager, player: Stop, streetFinish: Stop | null): GateMark[] {
    return [...this.checkpointMarks(missions, player, streetFinish), ...this.besides(missions)];
  }

  /** The event's pit gates and its next two slalom gates, as wide as they count. */
  private besides(missions: MissionManager): GateMark[] {
    if (!missions.eventRunning) return [];
    const pits = (missions.getCurrentMission().pits ?? []).map(({ x, z, yawRad, radius }): GateMark => ({ x, z, yawRad, halfWidthM: radius, look: 'pit' }));
    const slalom = missions.slalomAhead(2).map(({ x, z, nx, nz, halfM }, i): GateMark => ({ x, z, yawRad: Math.atan2(-nx, -nz), halfWidthM: halfM, look: i === 0 ? 'slalom' : 'slalomAfter' }));
    return [...pits, ...slalom];
  }

  private checkpointMarks(missions: MissionManager, player: Stop, streetFinish: Stop | null): GateMark[] {
    const { target } = missions;
    if (!target) return streetFinish ? [this.mark(this.gateTo(streetFinish, player), 'finish')] : [];
    const { course, gateProgress } = missions;
    const next = course.gates[course.open ? course.gates.findIndex((g) => g.x === target.x && g.z === target.z) : gateProgress.checkpointIndex];
    // A stop of a mission that has no order of gates.
    if (!next || next.x !== target.x || next.z !== target.z) return [this.mark(this.gateTo(target, player), 'next')];
    if (course.open) return this.openMarks(missions, target, player);
    const after = gateAfter(course, gateProgress);
    const bonus = missions.getCurrentMission().bonusSec?.[gateProgress.checkpointIndex];
    return after ? [this.mark(next, bonus ? 'bonus' : 'next'), this.mark(after.gate, after.last ? 'finish' : 'after')] : [this.mark(next, 'finish')];
  }

  /** Every checkpoint that counts now, each facing the way the player would come to it. */
  private openMarks(missions: MissionManager, target: Stop, player: Stop): GateMark[] {
    const { course, otherTargets } = missions;
    const { bonusSec } = missions.getCurrentMission();
    const finish = course.gates[course.gates.length - 1];
    return [target, ...otherTargets].map((stop) => {
      const gate = course.gates.find((g) => g.x === stop.x && g.z === stop.z)!;
      const faced = this.faced.get(gate);
      const mark = faced && Math.hypot(player.x - gate.x, player.z - gate.z) < TURNS_BEYOND_M ? faced : this.mark(this.facing(gate, player), gate === finish ? 'finish' : bonusSec?.[course.gates.indexOf(gate)] ? 'bonus' : 'next');
      this.faced.set(gate, mark);
      return mark;
    });
  }

  /** The gate across whichever of its roads leads most nearly from the player. */
  private facing(gate: RaceGate, player: Stop): RaceGate {
    let ways = this.ways.get(gate);
    if (!ways) {
      ways = roadsThrough(gate, this.graph).flatMap(({ x, z }) => [1, -1].map((way) => ({ ...gate, nx: x * way, nz: z * way })));
      this.ways.set(gate, ways);
    }
    const toward = (g: RaceGate) => (gate.x - player.x) * g.nx + (gate.z - player.z) * g.nz;
    return ways.reduce((a, b) => (toward(b) > toward(a) ? b : a), ways[0] ?? gate);
  }

  private gateTo(stop: Stop, player: Stop): RaceGate {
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
