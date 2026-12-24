import type { PoliceTuning } from '@metro/content';
import type { RoadblockSite, RoadblockSlot } from './policeTactics';

/*
 * How the cars of a roadblock stand: noses or tails together in a V, all
 * slanted one way, or one a little ahead of the next, a bit different every
 * time. Whatever the shape, they span the whole road and leave one way
 * through, somewhere, as wide as the difficulty says; no two cars overlap and
 * none stands off the road.
 */

type Shape = keyof PoliceTuning['roadblock']['shapes'];
/** How long and wide the parked cars are. */
export interface CarSize {
  lengthM: number;
  widthM: number;
}

type Point = readonly [across: number, along: number];

/** Half a road's width where the site does not say (a bare grid). */
const DEFAULT_HALF_WIDTH_M = 10;
/** Cars never stand closer than this. */
const CLEAR_M = 0.1;
/** This many shapes are drawn before trying with one car more. */
const DRAWS = 40;
/** On a road too narrow to stand across, a lone car turns at most this far along it. */
const LONE_TURN_RAD = (70 * Math.PI) / 180;

interface Parked {
  across: number;
  along: number;
  /** Off straight across the road. */
  turnRad: number;
}

function corners(car: Parked, lengthM: number, widthM: number): Point[] {
  const c = Math.cos(car.turnRad);
  const s = Math.sin(car.turnRad);
  return ([[1, 1], [1, -1], [-1, -1], [-1, 1]] as const).map(([l, w]) => {
    const x = (l * lengthM) / 2;
    const z = (w * widthM) / 2;
    return [car.across + x * c - z * s, car.along + x * s + z * c];
  });
}

/** How far a point is outside a car given by its corners in order; 0 inside. */
export function distanceToCar(p: Point, box: readonly Point[]): number {
  let inside = true;
  let best = Infinity;
  for (let i = 0; i < box.length; i++) {
    const a = box[i];
    const b = box[(i + 1) % box.length];
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    // The corners run clockwise, so inside is to the right of every side.
    if (ex * (p[1] - a[1]) - ez * (p[0] - a[0]) > 0) inside = false;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ez) / (ex * ex + ez * ez)));
    best = Math.min(best, Math.hypot(p[0] - a[0] - ex * t, p[1] - a[1] - ez * t));
  }
  return inside ? 0 : best;
}

/** The room between two parked cars; 0 when they touch or overlap. */
export function gapBetween(a: readonly Point[], b: readonly Point[]): number {
  let least = Infinity;
  for (const p of a) least = Math.min(least, distanceToCar(p, b));
  for (const p of b) least = Math.min(least, distanceToCar(p, a));
  return least;
}

/** How much of the road's width a car takes up. */
const takes = (car: Readonly<Parked>, size: Readonly<CarSize>): number => size.lengthM * Math.abs(Math.cos(car.turnRad)) + size.widthM * Math.abs(Math.sin(car.turnRad));

/**
 * Spreads the cars from kerb to kerb with `openM` left free before car number
 * `openAt` (after the last one: at the right kerb). What else is left over
 * goes between the others, by chance; where they are too long for the rest of the
 * road they stand behind one another there. False when that cannot be done.
 */
function spread(cars: Parked[], roadM: number, size: Readonly<CarSize>, openM: number, openAt: number, random: () => number): boolean {
  const n = cars.length;
  const spare = () => roadM - openM - cars.reduce((sum, c) => sum + takes(c, size), 0);
  if (spare() < 0 && n === 1) {
    const side = random() < 0.5 ? -1 : 1;
    for (let t = 0; t <= LONE_TURN_RAD && spare() < 0; t += 0.02) cars[0].turnRad = side * t;
  } else if (spare() < 0) {
    const stepM = (random() < 0.5 ? -1 : 1) * (size.widthM + CLEAR_M + random() * 0.5);
    cars.forEach((car, i) => {
      car.turnRad *= 0.3;
      car.along = (i % 2 === 0 ? -0.5 : 0.5) * stepM;
    });
  }
  const left = spare();
  // Between two cars that both stand on the same side of the way through.
  const pairs = n - 1 - (openAt > 0 && openAt < n ? 1 : 0);
  if (left < 0 && pairs === 0) return false;
  const shares = Array.from({ length: n }, () => 0.3 + random());
  const total = shares.reduce((a, b) => a + b, 0);
  let next = 0;
  const gap = () => (left >= 0 ? (left * shares[next++]) / total : left / pairs);
  let at = -roadM / 2;
  cars.forEach((car, i) => {
    at += i === openAt ? openM : i === 0 && left < 0 ? 0 : gap();
    const wide = takes(car, size);
    car.across = at + wide / 2;
    at += wide;
  });
  return true;
}

function draw(shape: Shape, count: number, turnRad: number, stepM: number): Parked[] {
  const mid = (count - 1) / 2;
  return Array.from({ length: count }, (_, i) => {
    const side = Math.sign(i - mid);
    // A car alone just stands a little askew.
    if (count === 1) return { across: 0, along: 0, turnRad };
    if (shape === 'vee') return { across: 0, along: Math.abs(i - mid) * stepM * 0.5, turnRad: side * turnRad };
    if (shape === 'slant') return { across: 0, along: (i - mid) * stepM * 0.5, turnRad };
    return { across: 0, along: (i % 2 === 0 ? -0.5 : 0.5) * stepM, turnRad: turnRad * 0.4 };
  });
}

function pickShape(weights: Readonly<Record<Shape, number>>, at: number): Shape {
  const shapes = Object.keys(weights) as Shape[];
  let left = at * shapes.reduce((sum, s) => sum + weights[s], 0);
  for (const s of shapes) {
    left -= weights[s];
    if (left < 0) return s;
  }
  return shapes[shapes.length - 1];
}

/** Whether the cars stand clear of each other on the road, with one way through of the right width and no other gap a car fits in. */
function holds(cars: readonly Parked[], roadM: number, size: Readonly<CarSize>, openAt: number, open: readonly [number, number], maxGapM: number): boolean {
  const boxes = cars.map((c) => corners(c, size.lengthM, size.widthM));
  if (boxes.some((box) => box.some((p) => Math.abs(p[0]) > roadM / 2 + 1e-6))) return false;
  const gaps = [Math.min(...boxes[0].map((p) => p[0])) + roadM / 2];
  for (let i = 1; i < boxes.length; i++) gaps.push(gapBetween(boxes[i - 1], boxes[i]));
  gaps.push(roadM / 2 - Math.max(...boxes[boxes.length - 1].map((p) => p[0])));
  return gaps.every((gap, i) => {
    if (i === openAt) return gap >= open[0] - 1e-6 && gap <= open[1] + 1e-6;
    return gap <= maxGapM && gap >= (i === 0 || i === cars.length ? -1e-6 : CLEAR_M);
  });
}

/**
 * Poses for a roadblock's cars, as few as span the road, or null when that
 * takes more than `maxCars`. `playerWidthM` is the width of the car to stop:
 * the way through is `openMarginM` wider. `random` (0..1) picks the shape and
 * where the way through is; the same numbers give the same roadblock.
 */
export function roadblockSlots(
  site: Readonly<RoadblockSite>,
  size: Readonly<CarSize>,
  playerWidthM: number,
  tuning: Readonly<PoliceTuning['roadblock']>,
  random: () => number,
): RoadblockSlot[] | null {
  const roadM = 2 * (site.halfWidth ?? DEFAULT_HALF_WIDTH_M);
  const open: [number, number] = [playerWidthM + tuning.openMarginM[0], playerWidthM + tuning.openMarginM[1]];
  let cars: Parked[] | null = null;
  for (let count = 1; count <= tuning.maxCars && !cars; count++) {
    // Even end to end they would not reach across.
    if (count * (Math.hypot(size.lengthM, size.widthM) + tuning.maxGapM) + open[1] < roadM) continue;
    for (let i = 0; i < DRAWS && !cars; i++) {
      const sign = random() < 0.5 ? -1 : 1;
      const turnRad = (sign * random() * tuning.maxTurnDeg * Math.PI) / 180;
      const stepM = (random() < 0.5 ? -1 : 1) * random() * tuning.maxStaggerM;
      const openM = open[0] + random() * (open[1] - open[0]);
      // On a road with no room for it between the cars, it is at the kerb after all.
      const atKerb = count === 1 || random() < tuning.kerbShare || i >= DRAWS / 2;
      const openAt = atKerb ? (random() < 0.5 ? 0 : count) : 1 + Math.min(count - 2, Math.floor(random() * (count - 1)));
      const drawn = draw(pickShape(tuning.shapes, random()), count, turnRad, stepM);
      if (spread(drawn, roadM, size, openM, openAt, random) && holds(drawn, roadM, size, openAt, open, tuning.maxGapM)) cars = drawn;
    }
  }
  if (!cars) return null;
  // Across is the right of the way the player comes; a heading h faces (-sin h, -cos h).
  return cars.map(({ across, along, turnRad }) => {
    const c = Math.cos(turnRad);
    const s = Math.sin(turnRad);
    const fx = -site.dirZ * c + site.dirX * s;
    const fz = site.dirX * c + site.dirZ * s;
    return {
      x: site.x - site.dirZ * across + site.dirX * along,
      z: site.z + site.dirX * across + site.dirZ * along,
      headingRad: Math.atan2(-fx, -fz),
    };
  });
}
