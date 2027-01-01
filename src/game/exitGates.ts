import { mat4, quat, vec3 } from '@metro/sim/engine/math';
import type { CityBake } from '@metro/sim/game/cityBake';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import type { RenderItem } from '../engine/renderer';

/*
 * The gates in the barriers where roads leave town. Each is one or two arms that lift for traffic on its way out.
 * They are only looks: the edge of the map holds the player, whether a gate is open or not.
 */

const RULES = STREET_RULES.exits;
/** Ground-level barriers stand this far past the edge, m. */
export const EXIT_BARRIER_OUT_M = 0.3;
/** A slanted road's gap is no wider than for a slant of this cosine. */
export const LEAST_ACROSS = 0.35;

/** One arm: it turns up round its foot at (x, y, z), and reaches `lengthM` from there along (alongX, alongZ) while it is down. */
export interface GateArm {
  x: number;
  y: number;
  z: number;
  alongX: number;
  alongZ: number;
  lengthM: number;
}

export interface ExitGate {
  /** The middle of the road at the edge, and the way out. */
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  halfWidth: number;
  arms: GateArm[];
  /** How far along the barrier, from the middle of the road, the gate takes its place. */
  from: number;
  to: number;
}

type Exit = CityBake['edgeExits'][number] & { y?: number };

/** The gate on a road out of town, across the whole road or on its right half only if the other one leads in. The barrier runs along (`lineX`, `lineZ`). */
export function exitGate(exit: Readonly<Exit>, isOneWay: boolean, lineX: number, lineZ: number): ExitGate {
  const { dirX, dirZ, halfWidth, y = 0 } = exit;
  // How much the road crosses the barrier head on: at a slant the gap is wider.
  const across = Math.max(Math.abs(dirX * lineZ - dirZ * lineX), LEAST_ACROSS);
  const half = halfWidth / across;
  const out = y > 0 ? 0 : EXIT_BARRIER_OUT_M / across;
  const [x, z] = [exit.edgeX + dirX * out, exit.edgeZ + dirZ * out];
  // To the right of whoever drives out.
  const right = Math.sign(-dirZ * lineX + dirX * lineZ) || 1;
  const arms = (isOneWay ? [1, -1] : [right]).map((side) => ({ x: x + lineX * half * side, y, z: z + lineZ * half * side, alongX: -lineX * side, alongZ: -lineZ * side, lengthM: half }));
  const [a, b] = isOneWay ? [-half, half] : [Math.min(0, right * half), Math.max(0, right * half)];
  return { x, y, z, dirX, dirZ, halfWidth, arms, from: a, to: b };
}

/** The gate for each road out of town that traffic leaves by, by the junction it ends at; none if they stay shut. */
export function exitGates(bake: Pick<CityBake, 'edgeExits' | 'elevatedEdgeExits' | 'roadGraph'>): Map<number, ExitGate> {
  const gates = new Map<number, ExitGate>();
  if (!RULES.gate) return gates;
  const add = (exit: Readonly<Exit>, lineX: number, lineZ: number): void => {
    const out = bake.roadGraph.nodes[exit.node].trafficOut;
    if (out === undefined || out.length === 0) gates.set(exit.node, exitGate(exit, out !== undefined, lineX, lineZ));
  };
  for (const e of bake.edgeExits) add(e, e.side === 'north' || e.side === 'south' ? 1 : 0, e.side === 'north' || e.side === 'south' ? 0 : 1);
  for (const e of bake.elevatedEdgeExits) add(e, -e.dirZ, e.dirX);
  return gates;
}

/** A car on the road. */
export interface GateCar {
  x: number;
  y: number;
  z: number;
  headingRad: number;
}

/** A car this far past the gate, m, is clear of it. */
const PAST_M = 9;

/** Whether the gate has to be open for a car: it drives out and is near, or still under it. */
export function wantsThrough(gate: Readonly<ExitGate>, car: Readonly<GateCar>): boolean {
  const [dx, dz] = [car.x - gate.x, car.z - gate.z];
  const along = dx * gate.dirX + dz * gate.dirZ;
  if (along < -RULES.openM || along > PAST_M || Math.abs(car.y - gate.y) > 3) return false;
  if (Math.abs(dz * gate.dirX - dx * gate.dirZ) > gate.halfWidth) return false;
  return -Math.sin(car.headingRad) * gate.dirX - Math.cos(car.headingRad) * gate.dirZ > 0.5;
}

/** A gate with its arms as they are drawn. */
export interface DrawnGate {
  gate: ExitGate;
  arms: RenderItem[];
  /** How far it is open, 0 to 1. */
  open: number;
}

const turn = quat.identity();
const at = vec3.create();
const one = vec3.create(1, 1, 1);

/** Turns the drawn arms of a gate to how far it is open. */
export function poseGate({ gate, arms, open }: DrawnGate): void {
  const angle = (open * RULES.liftDeg * Math.PI) / 180;
  arms.forEach((item, i) => {
    const arm = gate.arms[i];
    const half = arm.lengthM / 2;
    quat.fromEulerYXZ(turn, Math.atan2(-arm.alongZ, arm.alongX), 0, angle);
    vec3.set(at, arm.x + arm.alongX * half * Math.cos(angle), arm.y + RULES.armAtM + half * Math.sin(angle), arm.z + arm.alongZ * half * Math.cos(angle));
    mat4.fromPositionQuatScale(item.worldMatrix, at, turn, one);
    vec3.copy(item.boundingCenter, at);
  });
}

/** Lifts the gates for the cars that drive out, and shuts them behind the last one. */
export function moveGates(gates: readonly DrawnGate[], cars: readonly Readonly<GateCar>[], dt: number): void {
  for (const g of gates) {
    const wish = cars.some((car) => wantsThrough(g.gate, car)) ? 1 : 0;
    if (g.open === wish) continue;
    const step = dt / RULES.openSec;
    g.open = wish > g.open ? Math.min(1, g.open + step) : Math.max(0, g.open - step);
    poseGate(g);
  }
}
