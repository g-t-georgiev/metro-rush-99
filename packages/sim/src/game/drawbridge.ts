import { clamp } from '../engine/math';
import type { StaticBoxCollider, StaticRampCollider } from '../engine/physics';

/*
 * The harbour drawbridge: one 24-second cycle of closed, rising, fully raised
 * and lowering. While the leaves are low they are ramps you can jump; once
 * they pass DRAWBRIDGE_BLOCKING_RATIO they stand up as walls and the crossing
 * is an impassable gap until they come back down. Pure functions of the clock,
 * so the city, the traffic AI and tests agree.
 */

export const DRAWBRIDGE_CYCLE_SEC = 24;
/** Cycle fractions: closed until RISE_START, rising until RAISED, raised until LOWER, then lowering. */
const RISE_START = 0.42;
const RAISED = 0.56;
const LOWER = 0.86;
/** Leaves stand at this angle when fully raised (about 66 degrees: a wall, not a ramp). */
export const DRAWBRIDGE_MAX_ANGLE_RAD = 1.15;
/** Past this open ratio the leaves block the crossing instead of acting as ramps. */
export const DRAWBRIDGE_BLOCKING_RATIO = 0.5;
/** Traffic stops for the bridge this long before the leaves start to rise, so nobody is caught on it. */
export const DRAWBRIDGE_WARNING_SEC = 4;

/** 0 closed, 1 fully raised. */
export function drawbridgeOpenRatio(t: number): number {
  const cycle = (((t % DRAWBRIDGE_CYCLE_SEC) + DRAWBRIDGE_CYCLE_SEC) % DRAWBRIDGE_CYCLE_SEC) / DRAWBRIDGE_CYCLE_SEC;
  if (cycle <= RISE_START) return 0;
  if (cycle < RAISED) return (cycle - RISE_START) / (RAISED - RISE_START);
  if (cycle <= LOWER) return 1;
  return 1 - (cycle - LOWER) / (1 - LOWER);
}

export function drawbridgeAngleRad(openRatio: number): number {
  return clamp(openRatio, 0, 1) * DRAWBRIDGE_MAX_ANGLE_RAD;
}

export function isDrawbridgeBlocking(openRatio: number): boolean {
  return openRatio >= DRAWBRIDGE_BLOCKING_RATIO;
}

/**
 * Should traffic hold short of the bridge? From a few seconds before the
 * leaves start to rise until they are fully down again.
 */
export function drawbridgeGateClosed(t: number): boolean {
  return drawbridgeOpenRatio(t) > 0 || drawbridgeOpenRatio(t + DRAWBRIDGE_WARNING_SEC) > 0;
}

export interface DrawbridgeColliders {
  westRamp: StaticRampCollider;
  eastRamp: StaticRampCollider;
  /** Tall boxes over each leaf's footprint; sunk below ground while the leaves are low. */
  westWall: StaticBoxCollider;
  eastWall: StaticBoxCollider;
  /** Side rails of the leaves in short pieces, each a stretch of the crossing: they rise with the leaf under them. */
  rails: DrawbridgeRail[];
}

/** All of them, in the order they are put in. */
export const partsOf = (d: Readonly<DrawbridgeColliders>): (StaticRampCollider | StaticBoxCollider)[] => [d.westRamp, d.eastRamp, d.westWall, d.eastWall, ...d.rails.map((r) => r.box)];

export interface DrawbridgeRail {
  box: StaticBoxCollider;
  /** Where the piece starts and ends, in metres from its leaf's hinge along the ground. */
  from: number;
  to: number;
  /** 1 when its leaf points towards +x (the west one), else -1. */
  dir: 1 | -1;
}

const SUNK_Y = -20;
/** Top of a leaf lying flat, as its ramp collider has it. */
const LEAF_DECK_Y = 0.5;
export const BRIDGE_RAIL_HEIGHT_M = 1.05;
/** How far a side rail stands in from the edge of its bridge. */
export const BRIDGE_RAIL_IN_M = 0.42;
/** The collider goes on past the edge, so a fast car is pushed back onto the bridge and not off it. */
const RAIL_OUT_M = 0.6;
const RAIL_PIECE_M = 2;

/** The side rails of a flat bridge lying along x, from `x0` to `x1`. */
export function bridgeRails(x0: number, x1: number, z: number, width: number, deckY: number): StaticBoxCollider[] {
  return [-1, 1].map((side) => {
    const inner = z + side * (width * 0.5 - BRIDGE_RAIL_IN_M);
    const outer = z + side * (width * 0.5 + RAIL_OUT_M);
    return {
      kind: 'box',
      min: { x: x0, y: deckY - 0.3, z: Math.min(inner, outer) },
      max: { x: x1, y: deckY + BRIDGE_RAIL_HEIGHT_M, z: Math.max(inner, outer) },
      barrier: { x: 0, z: -side },
    };
  });
}

/** The leaves' side rails, posed by `poseDrawbridgeColliders`. */
export function createDrawbridgeRails(riverX: number, leafLength: number, bridgeZ: number, width: number): DrawbridgeRail[] {
  const pieces = Math.ceil(leafLength / RAIL_PIECE_M);
  const rails: DrawbridgeRail[] = [];
  for (const dir of [1, -1] as const) {
    const hinge = riverX - dir * leafLength;
    for (let i = 0; i < pieces; i++) {
      const from = (i / pieces) * leafLength;
      const to = ((i + 1) / pieces) * leafLength;
      const [xa, xb] = [hinge + dir * from, hinge + dir * to];
      for (const box of bridgeRails(Math.min(xa, xb), Math.max(xa, xb), bridgeZ, width, LEAF_DECK_Y)) rails.push({ box, from, to, dir });
    }
  }
  return rails;
}

/**
 * Pose the colliders for `openRatio`. The river runs north-south at `riverX`;
 * each leaf is `leafLength` long, hinged at the bank, and `width` wide along z.
 * Low leaves are ramps; blocking leaves swap to walls that stand from the
 * hinge across the leaf's footprint, so a car meets them at the bank.
 */
export function poseDrawbridgeColliders(
  cols: DrawbridgeColliders,
  openRatio: number,
  riverX: number,
  leafLength: number,
): void {
  const angle = drawbridgeAngleRad(openRatio);
  const cosA = Math.cos(angle);
  const lift = leafLength * Math.sin(angle);
  const half = leafLength * 0.5;
  const westHinge = riverX - leafLength;
  const eastHinge = riverX + leafLength;
  const blocking = isDrawbridgeBlocking(openRatio);

  cols.westRamp.center.x = westHinge + half * cosA;
  cols.eastRamp.center.x = eastHinge - half * cosA;
  for (const ramp of [cols.westRamp, cols.eastRamp]) {
    // A standing leaf is a wall, not something to drive up: park its ramp out of reach underground.
    ramp.height = blocking ? 0.25 : Math.max(0.25, lift + 0.25);
    ramp.length = leafLength * cosA;
    ramp.center.y = blocking ? SUNK_Y : 0.25;
  }

  for (const wall of [cols.westWall, cols.eastWall]) {
    wall.min.y = blocking ? 0 : SUNK_Y;
    wall.max.y = blocking ? lift + 0.25 : SUNK_Y + 0.1;
  }

  // The rails keep to their stretch of ground (the spatial grid files them by it) and follow the leaf's slope.
  const reach = leafLength * cosA;
  const slope = Math.tan(angle);
  for (const { box, from, to, dir } of cols.rails) {
    const end = Math.min(to, reach);
    if (blocking || end - from < 0.1) {
      box.min.y = SUNK_Y;
      box.max.y = SUNK_Y + 0.1;
      continue;
    }
    const hinge = riverX - dir * leafLength;
    if (dir > 0) box.max.x = hinge + end;
    else box.min.x = hinge - end;
    box.min.y = LEAF_DECK_Y - 0.3 + from * slope;
    box.max.y = LEAF_DECK_Y + BRIDGE_RAIL_HEIGHT_M + end * slope;
  }
}

/** Wall boxes for the leaves; their footprint never changes, only their height. */
export function createDrawbridgeWalls(
  riverX: number,
  leafLength: number,
  bridgeZ: number,
  width: number,
): { westWall: StaticBoxCollider; eastWall: StaticBoxCollider } {
  // The footprint of a leaf at the blocking angle: from the hinge out to where its tip stands.
  const reach = leafLength * Math.cos(drawbridgeAngleRad(DRAWBRIDGE_BLOCKING_RATIO));
  const z0 = bridgeZ - width * 0.5;
  const z1 = bridgeZ + width * 0.5;
  return {
    westWall: {
      kind: 'box',
      min: { x: riverX - leafLength, y: SUNK_Y, z: z0 },
      max: { x: riverX - leafLength + reach, y: SUNK_Y + 0.1, z: z1 },
    },
    eastWall: {
      kind: 'box',
      min: { x: riverX + leafLength - reach, y: SUNK_Y, z: z0 },
      max: { x: riverX + leafLength, y: SUNK_Y + 0.1, z: z1 },
    },
  };
}
