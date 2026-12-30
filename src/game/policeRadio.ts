import type { PoliceRadioKind } from '@metro/sim/ecs/events';

/** Distances are said to the nearest this many metres. */
const ROUND_M = 50;

/** `{from}` is the side it comes from, `{where}` how far off and which way it is. */
const LINES: Readonly<Record<PoliceRadioKind, readonly string[]>> = {
  sent: ['Dispatch: one more car on its way, {from}.', 'Dispatch: another car is joining, {from}.', 'Car to all: I am coming in {from}.'],
  special: ['Dispatch: special unit on its way, {from}.', 'Special unit to all: we take it from here, coming in {from}.'],
  block: ['Dispatch: roadblock set, {where}.', 'Car to all: the road is closed, {where}.'],
  'block-known': ['Dispatch: they got away that way before. Roadblock set, {where}.', 'Car to all: we know their way. The road is closed, {where}.'],
  tip: ['Dispatch: suspect reported {where}. Search the area.', 'Dispatch: somebody saw them {where}. Take a look.'],
  air: ['Air unit to all: I am over them soon. Only a road above hides them from me.', 'Dispatch: helicopter on its way. It sees everything but what is under a road.'],
  'air-lost': ['Air unit to all: I lost them. Searching, {where}.', 'Air unit to all: they are under cover, {where}.'],
  'air-home': ['Air unit to all: low on fuel, I am heading back.'],
  lost: ['Car to all: we lost them. Spread out.', 'Car to all: nobody sees them. Check the side streets.'],
};

type Side = 'ahead' | 'behind' | 'left' | 'right';

/** Which way (x, z) lies for a car at `at` that faces (-sin heading, -cos heading). */
export function sideOf(at: { x: number; z: number }, headingRad: number, x: number, z: number): Side {
  const dx = x - at.x;
  const dz = z - at.z;
  const ahead = -Math.sin(headingRad) * dx - Math.cos(headingRad) * dz;
  const right = Math.cos(headingRad) * dx - Math.sin(headingRad) * dz;
  if (Math.abs(ahead) >= Math.abs(right)) return ahead >= 0 ? 'ahead' : 'behind';
  return right > 0 ? 'right' : 'left';
}

const beside = (side: Side, to: string): string => (side === 'left' || side === 'right' ? `${to} the ${side}` : to === 'to' ? side : `${to} ${side}`);

/** The place a call's lines tell of, for the mark on the small map; null for one that names none. */
export function placeNamed({ kind, x, z }: { kind: PoliceRadioKind; x: number; z: number }): { x: number; z: number } | null {
  return LINES[kind].some((line) => line.includes('{')) ? { x, z } : null;
}

/** The line for one call, as the player hears it: which way and how far off are seen from their car. */
export function policeRadioLine(
  call: { kind: PoliceRadioKind; x: number; z: number },
  at: { x: number; z: number },
  headingRad: number,
  random: () => number = Math.random,
): string {
  const side = sideOf(at, headingRad, call.x, call.z);
  const meters = Math.max(ROUND_M, Math.round(Math.hypot(call.x - at.x, call.z - at.z) / ROUND_M) * ROUND_M);
  const lines = LINES[call.kind];
  return lines[Math.floor(random() * lines.length)].replace('{from}', beside(side, 'from')).replace('{where}', `${meters} m ${beside(side, 'to')}`);
}
